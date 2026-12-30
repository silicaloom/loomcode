import type { ClockPort } from "../ports/clock.ts";

export class ClockSystem implements ClockPort {
  now(): string {
    return new Date().toISOString();
  }
}
