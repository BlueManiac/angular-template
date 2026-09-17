import { ChangeDetectionStrategy, Component, computed, signal } from '@angular/core';
import { injectServerFn, injectServerFnMutation } from '@analogjs/router';
import { createUser, listUsers } from './users.server';

@Component({
  selector: 'app-users-page',
  template: `
    <main>
      <header>
        <p>Directory</p>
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
        <button type="submit" [disabled]="adding()">{{ adding() ? 'Adding...' : 'Add user' }}</button>
      </form>

      @if (error()) {
        <p class="error" role="alert">{{ error() }}</p>
      }

      @if (usersResource.isLoading()) {
        <p>Loading users...</p>
      } @else if (users().length === 0) {
        <p>No users yet.</p>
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
    </main>
  `,
  styles: `
    :host { display: block; min-height: 100dvh; color: #172b35; background: #f4f1e8; font-family: Georgia, serif; }
    main { max-width: 720px; margin: 0 auto; padding: 5rem 1.5rem; }
    header p { margin: 0; color: #bd4e2b; font: 700 .75rem/1.2 ui-monospace, monospace; letter-spacing: .1em; text-transform: uppercase; }
    h1 { margin: .5rem 0 2.5rem; font-size: 3.5rem; }
    form { display: grid; grid-template-columns: 1fr 1fr auto; gap: .75rem; align-items: end; padding: 1rem; border: 1px solid #172b35; }
    label { display: grid; gap: .35rem; font: 700 .8rem/1.2 ui-monospace, monospace; }
    input { box-sizing: border-box; width: 100%; padding: .65rem; border: 1px solid #78909a; border-radius: 0; background: #fff; font: 1rem Georgia, serif; }
    button { min-height: 2.55rem; border: 0; border-radius: 0; padding: .65rem .9rem; color: #fff; background: #172b35; font: 700 .8rem/1 ui-monospace, monospace; cursor: pointer; }
    button:disabled { cursor: wait; opacity: .65; }
    ul { margin: 2rem 0 0; padding: 0; border-top: 1px solid #b9b9ae; list-style: none; }
    li { display: grid; grid-template-columns: 1fr auto; gap: 1rem; padding: 1rem 0; border-bottom: 1px solid #b9b9ae; }
    span { color: #58707b; }
    .error { color: #9d261d; }
    @media (max-width: 600px) { main { padding-top: 3rem; } form { grid-template-columns: 1fr; } li { grid-template-columns: 1fr; gap: .25rem; } }
  `,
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
