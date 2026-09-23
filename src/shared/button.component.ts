import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

@Component({
  selector: 'app-button',
  host: { class: 'inline-block' },
  template: `
    <button [type]="type()" [disabled]="disabled()" (click)="pressed.emit()" class="cursor-pointer rounded-md bg-accent px-4 py-2.5 font-mono text-sm font-medium text-canvas transition-colors hover:bg-accent-hover disabled:cursor-wait disabled:opacity-65">
      <ng-content />
    </button>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ButtonComponent {
  readonly type = input<'button' | 'reset' | 'submit'>('button');
  readonly disabled = input(false);
  readonly pressed = output<void>();
}
