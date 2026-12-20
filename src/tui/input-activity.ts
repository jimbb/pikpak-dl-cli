// 记录最近一次用户输入时间，在连续按键期间短暂让出后台动画与纯进度刷屏，保证交互输入优先。
export const INPUT_COOLDOWN_MS = 180;
let lastInputAt = -Infinity;

export function markUserInput(now: number = performance.now()): void {
  lastInputAt = now;
}
export function userInputActive(now: number = performance.now(), cooldownMs = INPUT_COOLDOWN_MS): boolean {
  return now - lastInputAt < cooldownMs;
}
export function inputCooldownRemaining(now: number = performance.now(), cooldownMs = INPUT_COOLDOWN_MS): number {
  return Math.max(0, cooldownMs - (now - lastInputAt));
}
export function resetUserInput(): void {
  lastInputAt = -Infinity;
}
