$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
try {
Add-Type -WarningAction SilentlyContinue -TypeDefinition @'
using System;
using System.IO;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class PikpakLocalFiles {
  public static void WatchParent(int pid) {
    System.Diagnostics.Process parent = System.Diagnostics.Process.GetProcessById(pid);
    System.Threading.Thread watcher = new System.Threading.Thread(delegate() { try { parent.WaitForExit(); } finally { Environment.Exit(1); } });
    watcher.IsBackground = true; watcher.Start();
  }
  [StructLayout(LayoutKind.Sequential)] struct UnicodeName { public ushort Length, MaximumLength; public IntPtr Buffer; }
  [StructLayout(LayoutKind.Sequential)] struct Attributes { public int Length; public IntPtr RootDirectory, ObjectName; public uint Flags; public IntPtr SecurityDescriptor, QualityOfService; }
  [StructLayout(LayoutKind.Sequential)] struct IoStatus { public IntPtr Status, Information; }
  [StructLayout(LayoutKind.Sequential)] struct FileInfo {
    public uint Flags; public System.Runtime.InteropServices.ComTypes.FILETIME Created, Accessed, Modified;
    public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
  }
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern SafeFileHandle CreateFileW(string path, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle handle, out FileInfo info);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern uint GetFinalPathNameByHandleW(SafeFileHandle handle, StringBuilder path, uint length, uint flags);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool GetDiskFreeSpaceExW(string path, out ulong available, out ulong total, out ulong free);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool FlushFileBuffers(SafeFileHandle handle);
  [DllImport("ntdll.dll")] static extern int NtSetInformationFile(SafeFileHandle handle, out IoStatus status, IntPtr data, uint length, int informationClass);
  [DllImport("ntdll.dll")] static extern int NtCreateFile(out SafeFileHandle handle, uint access, ref Attributes attributes, out IoStatus status, IntPtr allocationSize, uint flags, uint share, uint disposition, uint options, IntPtr ea, uint eaLength);
  [DllImport("ntdll.dll")] static extern uint RtlNtStatusToDosError(int status);
  class Entry { public SafeFileHandle Handle; public FileStream Stream; public bool Directory; public string Volume; public uint Serial; }
  public class Identity { public string volume, file; }
  public class Info { public Identity identity; public string size; }
  public class Native { public string path, serial, index, created; }
  static Dictionary<string, Entry> entries = new Dictionary<string, Entry>();
  static bool IsTransientLock(uint error) { return error == 32 || error == 33; }
  static Exception Failure(string op, uint error) {
    string code = error == 80 || error == 183 ? "EEXIST" : error == 2 || error == 3 ? "ENOENT"
      : error == 112 || error == 39 ? "ENOSPC" : error == 5 ? "EACCES"
      : IsTransientLock(error) ? "EBUSY" : "native-failure";
    return new Exception(code + "|" + op + ".win32_" + error);
  }
  static bool WaitBeforeRetry(DateTime deadline, ref int delay) {
    int remaining = (int)(deadline - DateTime.UtcNow).TotalMilliseconds;
    if (remaining <= 0) return false;
    System.Threading.Thread.Sleep(Math.Min(delay, remaining));
    delay = Math.Min(delay * 2, 500);
    return true;
  }
  static void Name(string value) {
    if (String.IsNullOrEmpty(value) || value == "." || value == ".." || value.IndexOfAny(new char[]{'\\','/',':','\0'}) >= 0) throw new Exception("unsafe-path|name.invalid");
  }
  static Entry Get(string key) { Entry entry; if (!entries.TryGetValue(key, out entry)) throw new Exception("native-failure|handle.missing"); return entry; }
  static FileInfo NativeInfo(SafeFileHandle handle) {
    FileInfo info; if (!GetFileInformationByHandle(handle, out info)) throw Failure("stat", (uint)Marshal.GetLastWin32Error()); return info;
  }
  static string Save(Entry entry) { string id = Guid.NewGuid().ToString(); entries.Add(id, entry); return id; }
  public static string Root(string path) {
    SafeFileHandle handle = CreateFileW(path, 0x001201BF, 7, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero);
    if (handle.IsInvalid) { handle.Dispose(); throw Failure("root.open", (uint)Marshal.GetLastWin32Error()); }
    try {
      FileInfo info = NativeInfo(handle);
      if ((info.Flags & 0x400) != 0) throw new Exception("unsafe-path|root.reparse");
      if ((info.Flags & 0x10) == 0) throw new Exception("unsafe-path|root.not_dir");
      StringBuilder pathBuffer = new StringBuilder(32768);
      uint length = GetFinalPathNameByHandleW(handle, pathBuffer, (uint)pathBuffer.Capacity, 1);
      if (length == 0 || length >= pathBuffer.Capacity) throw new Exception("native-failure|root.final_path.win32_" + (uint)Marshal.GetLastWin32Error());
      string full = pathBuffer.ToString(); int end = full.IndexOf('}');
      if (!full.StartsWith(@"\\?\Volume{", StringComparison.OrdinalIgnoreCase) || end < 0) throw new Exception("native-failure|root.non_volume_path");
      return Save(new Entry { Handle=handle, Directory=true, Volume=full.Substring(0,end+1).ToLowerInvariant(), Serial=info.Volume });
    } catch { handle.Dispose(); throw; }
  }
  static SafeFileHandle OpenHandle(Entry parent, string name, bool directory, bool create, uint access, uint options, DateTime deadline) {
    if (!parent.Directory) throw new Exception("unsafe-path|open.parent_not_dir"); Name(name);
    IntPtr buffer = Marshal.StringToHGlobalUni(name), unicodePointer = IntPtr.Zero;
    SafeFileHandle handle = null;
    try {
      int length = Encoding.Unicode.GetByteCount(name); if (length > 65532) throw new Exception("unsafe-path|open.name_too_long");
      UnicodeName unicode = new UnicodeName { Length=(ushort)length, MaximumLength=(ushort)(length+2), Buffer=buffer };
      unicodePointer = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(UnicodeName))); Marshal.StructureToPtr(unicode, unicodePointer, false);
      Attributes attributes = new Attributes { Length=Marshal.SizeOf(typeof(Attributes)), RootDirectory=parent.Handle.DangerousGetHandle(), ObjectName=unicodePointer, Flags=0x1040 };
      int delay = 50;
      while (true) {
        IoStatus status;
        int result = NtCreateFile(out handle, access, ref attributes, out status, IntPtr.Zero,
          directory ? 0x10u : 0x80u, 7u, create ? 2u : 1u, options, IntPtr.Zero, 0);
        if (result >= 0 && handle != null && !handle.IsInvalid) break;
        if (handle != null) { handle.Dispose(); handle = null; }
        uint error = RtlNtStatusToDosError(result);
        if (!create && IsTransientLock(error) && WaitBeforeRetry(deadline, ref delay)) continue;
        throw Failure("open", error);
      }
      FileInfo info = NativeInfo(handle);
      if ((info.Flags & 0x400) != 0) throw new Exception("unsafe-path|open.reparse");
      if (info.Volume != parent.Serial) throw new Exception("unsafe-path|open.volume_mismatch");
      if (((info.Flags & 0x10) != 0) != directory) throw new Exception("unsafe-path|open.kind_mismatch");
      if (!directory && info.Links != 1) throw new Exception("unsafe-path|open.links_" + info.Links);
      return handle;
    } catch { if (handle != null) handle.Dispose(); throw; }
    finally { Marshal.FreeHGlobal(buffer); if (unicodePointer != IntPtr.Zero) Marshal.FreeHGlobal(unicodePointer); }
  }
  static Entry Open(Entry parent, string name, bool directory, bool create, bool readOnly) {
    if (create && readOnly) throw new Exception("native-failure|open.create_readonly");
    uint access = directory ? 0x001201BFu : readOnly ? 0x00120089u : 0x0012019Fu;
    uint options = 0x00200020u | (readOnly ? 0u : 2u) | (directory ? 1u : 0x40u);
    SafeFileHandle handle = OpenHandle(parent, name, directory, create, access, options, DateTime.UtcNow.AddMilliseconds(2500));
    try {
      Entry entry = new Entry { Handle=handle, Directory=directory, Volume=parent.Volume, Serial=parent.Serial };
      if (!directory) entry.Stream = new FileStream(handle, readOnly ? FileAccess.Read : FileAccess.ReadWrite, 65536, false);
      return entry;
    } catch { handle.Dispose(); throw; }
  }
  public static string Child(string parent, string name, bool directory, bool create, bool readOnly) { return Save(Open(Get(parent), name, directory, create, readOnly)); }
  static ulong Pair(uint high, uint low) { return ((ulong)high << 32) | low; }
  public static Info Information(string key) {
    Entry entry = Get(key); FileInfo info = NativeInfo(entry.Handle);
    if ((info.Flags & 0x400) != 0) throw new Exception("unsafe-path|info.reparse");
    if (info.Volume != entry.Serial) throw new Exception("unsafe-path|info.volume_mismatch");
    return new Info { identity=new Identity { volume=entry.Volume, file=Pair(info.IndexHigh,info.IndexLow).ToString()+":"+Pair((uint)info.Created.dwHighDateTime,(uint)info.Created.dwLowDateTime).ToString() }, size=Pair(info.SizeHigh,info.SizeLow).ToString() };
  }
  // 供调用方用自己的文件描述符直接读写：返回 GUID 卷形式的完整路径，以及卷序列号、文件索引和创建时间，
  // 调用方据此确认打开的是同一个文件（不是被替换的路径）。
  public static Native NativeOf(string key) {
    Entry entry = Get(key); if (entry.Directory) throw new Exception("native-failure|native.is_dir");
    FileInfo info = NativeInfo(entry.Handle);
    if ((info.Flags & 0x400) != 0) throw new Exception("unsafe-path|native.reparse");
    if (info.Volume != entry.Serial) throw new Exception("unsafe-path|native.volume_mismatch");
    if (info.Links != 1) throw new Exception("unsafe-path|native.links_" + info.Links);
    StringBuilder buffer = new StringBuilder(32768);
    uint length = GetFinalPathNameByHandleW(entry.Handle, buffer, (uint)buffer.Capacity, 1);
    if (length == 0 || length >= buffer.Capacity) throw new Exception("native-failure|native.final_path.win32_" + (uint)Marshal.GetLastWin32Error());
    return new Native { path=buffer.ToString(), serial=info.Volume.ToString(), index=Pair(info.IndexHigh,info.IndexLow).ToString(),
      created=Pair((uint)info.Created.dwHighDateTime,(uint)info.Created.dwLowDateTime).ToString() };
  }
  public static string Free(string key) {
    Entry entry = Get(key); ulong available,total,free;
    if (!GetDiskFreeSpaceExW(entry.Volume+"\\",out available,out total,out free)) throw Failure("free", (uint)Marshal.GetLastWin32Error());
    return available.ToString();
  }
  public static string Read(string key, string offset, int length) {
    if (length < 0 || length > 524288) throw new Exception("native-failure|read.length");
    Entry entry=Get(key); if (entry.Directory) throw new Exception("native-failure|read.is_dir");
    entry.Stream.Position=Int64.Parse(offset); byte[] bytes=new byte[length]; int read=entry.Stream.Read(bytes,0,length); return Convert.ToBase64String(bytes,0,read);
  }
  public static void Write(string key, string offset, string data) {
    Entry entry=Get(key); if (entry.Directory) throw new Exception("native-failure|write.is_dir");
    byte[] bytes=Convert.FromBase64String(data); if (bytes.Length>65536) throw new Exception("native-failure|write.length");
    entry.Stream.Position=Int64.Parse(offset); entry.Stream.Write(bytes,0,bytes.Length);
  }
  public static void Truncate(string key, string size) { Get(key).Stream.SetLength(Int64.Parse(size)); }
  public static void Sync(string key) {
    Entry entry=Get(key);
    if (entry.Stream != null) entry.Stream.Flush(true);
    else if (!FlushFileBuffers(entry.Handle)) {
      uint error=(uint)Marshal.GetLastWin32Error();
      if (error!=1 && error!=50) throw Failure("sync", error);
    }
  }
  public static bool Publish(string source, string name, string destination, string target) {
    Name(target); Entry parent=Get(source), destinationEntry=Get(destination);
    if (!destinationEntry.Directory) throw new Exception("unsafe-path|publish.dest_not_dir");
    if (parent.Volume!=destinationEntry.Volume) throw new Exception("unsafe-path|publish.cross_volume");
    byte[] text=Encoding.Unicode.GetBytes(target);
    int rootOffset=IntPtr.Size==8 ? 8 : 4, lengthOffset=rootOffset+IntPtr.Size, nameOffset=lengthOffset+4;
    IntPtr data=Marshal.AllocHGlobal(nameOffset+text.Length+2);
    try {
      for (int i=0;i<nameOffset+text.Length+2;i++) Marshal.WriteByte(data,i,0);
      Marshal.WriteIntPtr(data,rootOffset,destinationEntry.Handle.DangerousGetHandle());
      Marshal.WriteInt32(data,lengthOffset,text.Length); Marshal.Copy(text,0,IntPtr.Add(data,nameOffset),text.Length);
      // kernel32 的 FileRenameInfo 会把文件名按当前目录展开成绝对路径，与 RootDirectory 冲突（错误 87）；直接走 NT 接口保持相对名。
      // 只申请 DELETE | SYNCHRONIZE | FILE_READ_ATTRIBUTES 并共享删除，避免与杀毒扫描或资源管理器短暂冲突；遇短暂占用在有界时间窗内重试。
      DateTime deadline=DateTime.UtcNow.AddMilliseconds(3500);
      int delay=50;
      while (true) {
        SafeFileHandle handle=OpenHandle(parent,name,false,false,0x00110080u,0x00200060u,deadline);
        try {
          IoStatus renameStatus; int renameResult=NtSetInformationFile(handle,out renameStatus,data,(uint)(nameOffset+text.Length+2),10);
          if (renameResult>=0) return true;
          uint error=RtlNtStatusToDosError(renameResult);
          if (error==80 || error==183) return false;
          if ((IsTransientLock(error) || error==5) && WaitBeforeRetry(deadline,ref delay)) continue;
          throw Failure("publish.rename", error);
        } finally { handle.Dispose(); }
      }
    } finally { Marshal.FreeHGlobal(data); }
  }
  // 按目录句柄打开文件、核对身份，再对同一个句柄设置删除标记（FileDispositionInformation），不经过路径。
  public static bool Remove(string directory, string name, string volume, string file) {
    Entry parent=Get(directory);
    SafeFileHandle handle=OpenHandle(parent,name,false,false,0x00110080u,0x00200060u,DateTime.UtcNow.AddMilliseconds(2500));
    try {
      FileInfo info=NativeInfo(handle);
      string actual=Pair(info.IndexHigh,info.IndexLow).ToString()+":"+Pair((uint)info.Created.dwHighDateTime,(uint)info.Created.dwLowDateTime).ToString();
      if (parent.Volume!=volume || actual!=file) return false;
      IntPtr data=Marshal.AllocHGlobal(4);
      try {
        Marshal.WriteInt32(data,0,1);
        IoStatus status; int result=NtSetInformationFile(handle,out status,data,1,13);
        if (result<0) throw Failure("remove.dispose", RtlNtStatusToDosError(result));
      } finally { Marshal.FreeHGlobal(data); }
      return true;
    } finally { handle.Dispose(); }
  }
  public static void Close(string key) {
    Entry entry; if (!entries.TryGetValue(key,out entry)) return;
    entries.Remove(key); if (entry.Stream!=null) entry.Stream.Dispose(); else entry.Handle.Dispose();
  }
  public static void CloseAll() { foreach (string key in new List<string>(entries.Keys)) Close(key); }
}
'@
[PikpakLocalFiles]::WatchParent([int]$env:PIKPAK_BRIDGE_PARENT_PID)
[Console]::WriteLine('{"ready":true}')
while (($line = [Console]::In.ReadLine()) -ne $null) {
  $r = $null
  try {
    $r = $line | ConvertFrom-Json
    $value = $null
    switch ($r.action) {
      'root' { $value = [PikpakLocalFiles]::Root([string]$r.path) }
      'child' { $value = [PikpakLocalFiles]::Child([string]$r.parent,[string]$r.name,[bool]$r.directory,[bool]$r.create,[bool]$r.readOnly) }
      'info' { $value = [PikpakLocalFiles]::Information([string]$r.id) }
      'native' { $value = [PikpakLocalFiles]::NativeOf([string]$r.id) }
      'free' { $value = [PikpakLocalFiles]::Free([string]$r.id) }
      'read' { $value = [PikpakLocalFiles]::Read([string]$r.id,[string]$r.offset,[int]$r.length) }
      'write' { [PikpakLocalFiles]::Write([string]$r.id,[string]$r.offset,[string]$r.data) }
      'truncate' { [PikpakLocalFiles]::Truncate([string]$r.id,[string]$r.size) }
      'sync' { [PikpakLocalFiles]::Sync([string]$r.id) }
      'publish' { $value = [PikpakLocalFiles]::Publish([string]$r.id,[string]$r.name,[string]$r.target,[string]$r.targetName) }
      'remove' { $value = [PikpakLocalFiles]::Remove([string]$r.id,[string]$r.name,[string]$r.volume,[string]$r.file) }
      'close' { [PikpakLocalFiles]::Close([string]$r.id) }
      default { throw 'native-failure|action.unknown' }
    }
    [Console]::WriteLine((@{ok=$true;value=$value} | ConvertTo-Json -Compress -Depth 5))
  } catch {
    $errorValue=$_.Exception
    while ($errorValue.InnerException) { $errorValue=$errorValue.InnerException }
    $raw=[string]$errorValue.Message
    $parts=$raw -split '\|', 2
    $code=$parts[0]
    $detail=if ($parts.Length -gt 1) { $parts[1] } else { '' }
    $win32=$errorValue.HResult -band 65535
    if ($win32 -in @(112,39)) { $code='ENOSPC'; if (-not $detail) { $detail="win32_$win32" } }
    if ($code -notin @('EEXIST','ENOENT','ENOSPC','EACCES','EBUSY','unsafe-path')) {
      $code='native-failure'
      if (-not $detail) { $detail=('hresult_0x{0:x8}' -f $errorValue.HResult) }
    }
    $actionName=if ($r -and $r.action -match '^[a-z]+$') { [string]$r.action } else { '' }
    if ($actionName -and $detail) { $detail="$actionName.$detail" } elseif ($actionName) { $detail=$actionName }
    if ($detail -notmatch '^[a-z0-9_.:-]{1,80}$') { $detail=$null }
    $payload=if ($detail) { @{ok=$false;code=$code;detail=$detail} } else { @{ok=$false;code=$code} }
    [Console]::WriteLine(($payload | ConvertTo-Json -Compress))
  }
}
} catch { [Console]::WriteLine('{"ok":false,"code":"native-failure"}'); exit 1 }
finally { if ('PikpakLocalFiles' -as [type]) { [PikpakLocalFiles]::CloseAll() } }
