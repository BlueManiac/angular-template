import { ChangeDetectionStrategy, Component, computed, signal } from '@angular/core';
import { injectServerFn, injectServerFnMutation } from '@analogjs/router';
import { ButtonComponent } from '../../shared/button.component';
import { createUser, listUsers } from './users.server';

@Component({
  selector: 'app-users-page',
  template: `
    <header class="mb-10">
      <p class="font-mono text-xs font-semibold tracking-widest text-accent uppercase">Directory</p>
      <h1 class="mt-3 font-display text-5xl font-bold leading-tight sm:text-7xl">Users</h1>
    </header>

      <form (submit)="addUser(name.value, email.value, form, $event)" #form class="grid gap-4 rounded-xl border border-border bg-surface p-5 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
        <label class="font-mono text-xs font-semibold tracking-wide">
          Name
          <input #name name="name" required class="mt-1.5 w-full rounded-md border border-border bg-field px-3 py-2 font-sans text-base" />
        </label>
        <label class="font-mono text-xs font-semibold tracking-wide">
          Email
          <input #email name="email" type="email" required class="mt-1.5 w-full rounded-md border border-border bg-field px-3 py-2 font-sans text-base" />
        </label>
        <app-button type="submit" [disabled]="adding()">{{ adding() ? 'Adding...' : 'Add user' }}</app-button>
      </form>

      @if (error()) {
        <p class="mt-4 text-danger" role="alert">{{ error() }}</p>
      }

      @if (usersResource.isLoading()) {
        <p class="mt-8">Loading users...</p>
      } @else if (users().length === 0) {
        <p class="mt-8">No users yet.</p>
      } @else {
        <ul class="mt-8 divide-y divide-border border-y border-border">
          @for (user of users(); track user.id) {
            <li class="flex flex-col gap-1 py-4 sm:flex-row sm:items-center sm:justify-between">
              <strong>{{ user.name }}</strong>
              <span class="text-muted">{{ user.email }}</span>
            </li>
          }
        </ul>
      }
  `,
  imports: [ButtonComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class UsersPage {
  readonly usersResource = injectServerFn(listUsers);
  readonly users = computed(() => this.usersResource.value() ?? []);
  readonly adding = signal(false);
  readonly error = signal<string | undefined>(undefined);
  private readonly addUserRequest = injectServerFnMutation(createUser);

  async addUser(name: string, email: string, form: HTMLFormElement, event: SubmitEvent): Promise<void> {
    event.preventDefault();
    this.adding.set(true);
    this.error.set(undefined);

    try {
      await this.addUserRequest({ name, email });
      this.usersResource.reload();
      form.reset();
    } catch (error: unknown) {
      this.error.set(error instanceof Error ? error.message : 'Unable to add user.');
    } finally {
      this.adding.set(false);
    }
  }
}
