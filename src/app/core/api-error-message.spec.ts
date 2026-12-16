import { HttpErrorResponse } from '@angular/common/http';

import { apiErrorMessage } from './system-update.service';

// Le message du serveur est ce qui explique un refus au praticien (par exemple « retirez d'abord
// ce règlement de la remise ») : il doit passer avant le message générique de l'écran.
describe('apiErrorMessage', () => {
  const fallback = 'Impossible d\'annuler la facture.';

  it('shows the server explanation of a refusal', () => {
    const error = new HttpErrorResponse({ status: 409, error: { message: 'Un règlement de cette facture figure dans une remise en banque.' } });
    expect(apiErrorMessage(error, fallback)).toBe('Un règlement de cette facture figure dans une remise en banque.');
  });

  it('says the server cannot be reached when the request never arrived', () => {
    expect(apiErrorMessage(new HttpErrorResponse({ status: 0 }), fallback)).toBe('Serveur injoignable.');
  });

  it('falls back to the screen message otherwise', () => {
    expect(apiErrorMessage(new HttpErrorResponse({ status: 500, error: { message: '   ' } }), fallback)).toBe(fallback);
    expect(apiErrorMessage(new Error('boom'), fallback)).toBe(fallback);
  });
});
