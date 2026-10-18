import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { serverFunctionMocks } from '../../test/server-function-mocks';
import { UsersPage } from './users.page';

vi.mock('./users.server', () => ({
  createUser: vi.fn(),
  listUsers: vi.fn(),
}));

describe('UsersPage', () => {
  beforeEach(() => {
    serverFunctionMocks.mutation.mockResolvedValue(undefined);
  });

  it('submits a user and refreshes the directory', async () => {
    const fixture = TestBed.createComponent(UsersPage);
    fixture.detectChanges();
    const rootElement = fixture.nativeElement as HTMLElement;
    const nameInput = rootElement.querySelector('input[name="name"]') as HTMLInputElement | null;
    const emailInput = rootElement.querySelector('input[name="email"]') as HTMLInputElement | null;

    if (!nameInput || !emailInput) {
      throw new Error('Expected name and email inputs.');
    }

    nameInput.value = 'Template test user';
    emailInput.value = 'template-test@example.test';
    rootElement.querySelector('button')?.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(serverFunctionMocks.mutation).toHaveBeenCalledWith({ name: 'Template test user', email: 'template-test@example.test' });
    expect(serverFunctionMocks.resource.reload).toHaveBeenCalledOnce();
    expect(nameInput.value).toBe('');
    expect(emailInput.value).toBe('');
  });
});