import { ChangeDetectionStrategy, Component, computed, signal } from '@angular/core';
import { injectServerFn, injectServerFnMutation } from '@analogjs/router';
import { ButtonComponent } from '../../shared/button.component';
import { createUser, listUsers } from './users.server';

@Component({
  selector: 'app-users-page',
  template: `
    <header>
      <p class="eyebrow">Directory</p>
      <h1>Users</h1>
    </header>

      <form (submit)="addUser(name.value, email.value, form, $event)" #form>
        <label>
          Name
          <input #name name="name" required />
        </label>
        <label>
          Email
          <input #email name="email" type="email" required />
        </label>
        <app-button type="submit" [disabled]="adding()">{{ adding() ? 'Adding...' : 'Add user' }}</app-button>
      </form>

      @if (error()) {
        <p class="error" role="alert">{{ error() }}</p>
      }

      @if (usersResource.isLoading()) {
        <p class="status">Loading users...</p>
      } @else if (users().length === 0) {
        <p class="status">No users yet.</p>
      } @else {
        <ul>
          @for (user of users(); track user.id) {
            <li>
              <strong>{{ user.name }}</strong>
              <span>{{ user.email }}</span>
            </li>
          }
        </ul>
      }
  `,
  styleUrl: './users.page.css',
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
