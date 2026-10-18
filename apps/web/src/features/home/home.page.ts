import { ChangeDetectionStrategy, Component, computed, signal } from '@angular/core';
import { ButtonComponent } from '../../shared/button.component';

@Component({
  selector: 'app-home-page',
  template: `
    <p class="eyebrow">Angular + Analog starter</p>
    <h1>Build close to the behavior.</h1>
    <p class="intro">A compact full-stack template for fast, typed feature work.</p>
      <section class="counter" aria-labelledby="counter-title">
        <div>
          <p class="eyebrow">Signal check</p>
          <h2 id="counter-title">{{ count() }} local edits</h2>
          <p class="counter-detail">Doubled value: {{ doubled() }}</p>
        </div>
          <app-button (pressed)="increment()">Increment</app-button>
      </section>
  `,
    styleUrl: './home.page.css',
    imports: [ButtonComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class HomePage {
  readonly count = signal(0);
  readonly doubled = computed(() => this.count() * 2);

  increment(): void { this.count.update((value) => value + 1); }
}