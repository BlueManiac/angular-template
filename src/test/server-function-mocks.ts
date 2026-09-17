import { vi } from 'vitest';

export const serverFunctionMocks = {
  mutation: vi.fn(),
  resource: {
    isLoading: vi.fn(() => false),
    reload: vi.fn(),
    value: vi.fn(() => []),
  },
};

export function resetServerFunctionMocks(): void {
  serverFunctionMocks.mutation.mockReset();
  serverFunctionMocks.resource.isLoading.mockReset().mockReturnValue(false);
  serverFunctionMocks.resource.reload.mockReset();
  serverFunctionMocks.resource.value.mockReset().mockReturnValue([]);
}