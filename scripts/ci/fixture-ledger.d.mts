type Env = Record<string, string | undefined>;
export function createFixtureLedger(env: Env, ownerId: string, fetchImpl?: typeof fetch): {
  recordEvent(id: string, owner?: string): string;
  forgetEvent(id: string): void;
  recordAccount(id: string): string;
  pending(): { events: number; accounts: number };
  cleanup(): Promise<{ events: string[]; accounts: string[] }>;
};
