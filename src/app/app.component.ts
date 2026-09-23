import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';

@Component({
  selector: 'app-root',
  imports: [RouterLink, RouterLinkActive, RouterOutlet],
  template: `
    <main class="min-h-dvh bg-canvas font-body text-ink">
      <div class="mx-auto max-w-3xl px-6 py-16 sm:py-24">
        <nav class="mb-12 flex items-center justify-between" aria-label="Primary navigation">
          <a routerLink="/" class="font-display text-xl font-bold">Analog</a>
          <div class="flex rounded-md border border-border p-1 font-mono text-xs font-semibold">
            <a routerLink="/" routerLinkActive="bg-surface text-ink" [routerLinkActiveOptions]="{ exact: true }" class="rounded px-3 py-2 text-muted transition-colors hover:text-ink">Home</a>
            <a routerLink="/users" routerLinkActive="bg-surface text-ink" class="rounded px-3 py-2 text-muted transition-colors hover:text-ink">Users</a>
          </div>
        </nav>
        <router-outlet />
      </div>
    </main>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AppComponent {}