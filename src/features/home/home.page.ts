import { ChangeDetectionStrategy, Component, computed, signal } from '@angular/core';
import { ButtonComponent } from '../../shared/button.component';

@Component({
  selector: 'app-home-page',
  template: `
    <p class="font-mono text-xs font-semibold tracking-widest text-accent uppercase">Angular + Analog starter</p>
    <h1 class="mt-3 max-w-2xl font-display text-5xl font-bold leading-tight sm:text-7xl">Build close to the behavior.</h1>
    <p class="mt-6 max-w-xl text-xl leading-relaxed">A compact full-stack template for fast, typed feature work.</p>
      <section class="mt-12 flex max-w-xl flex-col gap-6 rounded-xl border border-border bg-surface p-6 shadow-sm sm:flex-row sm:items-end sm:justify-between" aria-labelledby="counter-title">
        <div>
          <p class="font-mono text-xs font-semibold tracking-widest text-accent uppercase">Signal check</p>
          <h2 id="counter-title" class="mt-3 font-display text-2xl font-bold">{{ count() }} local edits</h2>
          <p class="mt-2 text-muted">Doubled value: {{ doubled() }}</p>
        </div>
          <app-button (pressed)="increment()">Increment</app-button>
      </section>
  `,
        imports: [ButtonComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class HomePage {
  readonly count = signal(0);
  readonly doubled = computed(() => this.count() * 2);

  increment(): void { this.count.update((value) => value + 1); }
}