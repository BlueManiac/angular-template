/// <reference types="bun" />
import { dlopen, ptr } from 'bun:ffi';

const processQueryLimitedInformation = 0x1000;
const synchronize = 0x100000;
const waitObject = 0;
const waitTimeout = 258;
const invalidParameter = 87;
const windowsEpoch = 116_444_736_000_000_000n;
const ticksPerMillisecond = 10_000n;

const { symbols } = dlopen('kernel32.dll', {
  OpenProcess: { args: ['u32', 'bool', 'u32'], returns: 'ptr' },
  GetProcessTimes: { args: ['ptr', 'ptr', 'ptr', 'ptr', 'ptr'], returns: 'bool' },
  WaitForSingleObject: { args: ['ptr', 'u32'], returns: 'u32' },
  CloseHandle: { args: ['ptr'], returns: 'bool' },
  GetLastError: { args: [], returns: 'u32' },
});

export function verifyWindowsProcess(pid: number, recordedAt: number): boolean {
  const handle = symbols.OpenProcess(processQueryLimitedInformation | synchronize, false, pid);
  if (handle === null) {
    const error = symbols.GetLastError();
    if (error === invalidParameter) return false;
    throw new Error(`Could not open Watchtower PID ${pid}: Windows error ${error}`);
  }
  try {
    const times = Buffer.alloc(32);
    if (!symbols.GetProcessTimes(handle, ptr(times, 0), ptr(times, 8), ptr(times, 16), ptr(times, 24))) {
      throw new Error(`Could not read start time for Watchtower PID ${pid}: Windows error ${symbols.GetLastError()}`);
    }
    const result = symbols.WaitForSingleObject(handle, 0);
    if (result === waitObject) return false;
    if (result !== waitTimeout) {
      throw new Error(`Could not verify Watchtower PID ${pid}: Windows error ${symbols.GetLastError()}`);
    }
    const recordedTicks = BigInt(recordedAt) * ticksPerMillisecond + windowsEpoch;
    return times.readBigUInt64LE(0) < recordedTicks;
  } finally {
    symbols.CloseHandle(handle);
  }
}
