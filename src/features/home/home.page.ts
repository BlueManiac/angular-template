import { ChangeDetectionStrategy, Component, computed, signal } from '@angular/core';

@Component({
  selector: 'app-home-page',
  template: `
    <main class="shell">
      <p class="eyebrow">Angular + Analog starter</p>
      <h1>Build close to the behavior.</h1>
      <p class="intro">A compact full-stack template for fast, typed feature work.</p>
      <section class="counter" aria-labelledby="counter-title">
        <div>
          <p class="eyebrow">Signal check</p>
          <h2 id="counter-title">{{ count() }} local edits</h2>
          <p class="muted">Doubled value: {{ doubled() }}</p>
        </div>
        <button type="button" (click)="increment()">Increment</button>
      </section>
    </main>
  `,
  styles: `
    :host { display: block; min-height: 100dvh; color: #18313a; background: radial-gradient(circle at 15% 10%, #f5d6b7, transparent 32%), linear-gradient(135deg, #edf5f1, #d9e5ed); }
    .shell { max-width: 860px; margin: 0 auto; padding: 12rem 2rem 6rem; }
    .eyebrow { margin: 0 0 1rem; color: #bb4e32; font: 700 .75rem/1.2 ui-monospace, SFMono-Regular, monospace; letter-spacing: .12em; text-transform: uppercase; }
    h1 { max-width: 680px; margin: 0; font: 700 clamp(3.5rem, 9vw, 7rem)/.92 Georgia, serif; letter-spacing: 0; }
    .intro { max-width: 34rem; margin: 2rem 0 4rem; font: 400 1.25rem/1.5 Georgia, serif; }
    .counter { display: flex; align-items: end; justify-content: space-between; gap: 2rem; max-width: 560px; padding: 1.5rem; border: 1px solid #18313a; background: rgba(255,255,255,.35); }
    h2 { margin: 0; font: 700 1.65rem/1.1 Georgia, serif; }
    .muted { margin: .6rem 0 0; color: #527078; }
    button { border: 0; padding: .8rem 1rem; color: #f8f3ea; background: #18313a; font: 700 .9rem/1 ui-monospace, SFMono-Regular, monospace; cursor: pointer; }
    button:hover { background: #bb4e32; }
    @media (max-width: 600px) { .shell { padding: 7rem 1.25rem 3rem; } .counter { align-items: start; flex-direction: column; } }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class HomePage {
  readonly count = signal(0);
  readonly doubled = computed(() => this.count() * 2);

  increment(): void { this.count.update((value) => value + 1); }
}