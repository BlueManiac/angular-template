import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { HomePage } from './home.page';

describe('HomePage', () => {
  it('renders and updates signal state', () => {
    const fixture = TestBed.createComponent(HomePage);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('h2')?.textContent).toContain('0 local edits');
    fixture.nativeElement.querySelector('button')?.click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('h2')?.textContent).toContain('1 local edits');
  });
});