import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormControl, ReactiveFormsModule } from '@angular/forms';

import { InvoiceColorFieldComponent } from './invoice-color-field.component';

@Component({
  imports: [ReactiveFormsModule, InvoiceColorFieldComponent],
  template: '<app-invoice-color-field [formControl]="control" />'
})
class Host {
  readonly control = new FormControl('', { nonNullable: true });
}

describe('InvoiceColorFieldComponent', () => {
  function setup(value: string) {
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.control.setValue(value);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    return {
      fixture,
      root,
      control: fixture.componentInstance.control,
      checked: () => [...root.querySelectorAll<HTMLInputElement>('input[type="radio"]')].filter((radio) => radio.checked).map((radio) => radio.value),
      picker: () => root.querySelector<HTMLInputElement>('input[type="color"]')
    };
  }

  it('part du gris, sans sélecteur libre, et enregistre la couleur prête choisie', () => {
    const { fixture, root, control, checked, picker } = setup('');
    expect(checked()).toEqual(['']);
    expect(picker()).toBeNull();
    root.querySelector<HTMLInputElement>('input[value="#1f4e79"]')!.click();
    fixture.detectChanges();
    expect(control.value).toBe('#1f4e79');
    expect(control.dirty).toBeTrue();
    expect(checked()).toEqual(['#1f4e79']);
  });

  it('garde une couleur libre déjà enregistrée, puis revient à une couleur prête', () => {
    const { fixture, root, control, checked, picker } = setup('#225588');
    expect(checked()).toEqual([]);
    expect(picker()!.value).toBe('#225588');
    picker()!.value = '#336699';
    picker()!.dispatchEvent(new Event('input'));
    expect(control.value).toBe('#336699');
    root.querySelector<HTMLInputElement>('input[type="radio"]')!.click();
    fixture.detectChanges();
    expect(control.value).toBe('');
    expect(picker()).toBeNull();
  });
});
