import { ANTECEDENT_GROUPS, antecedentDate, antecedentGroupOf, antecedentKey } from './antecedents';

describe('antécédents à cocher', () => {
  it('chaque libellé n’existe que dans un groupe', () => {
    const keys = ANTECEDENT_GROUPS.flatMap((group) => group.labels.map(antecedentKey));
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('retrouve le groupe d’un type, sauf s’il est inconnu ou ambigu', () => {
    expect(antecedentGroupOf('tete')).toBe('Chirurgie');
    expect(antecedentGroupOf('Psychologie')).toBe('');
    expect(antecedentGroupOf('Cardiologie')).toBe('');
  });

  it('garde la précision de la date, et accepte l’absence de date', () => {
    expect(antecedentDate('2017')).toEqual({ precision: 'year', dateDisplay: '2017', sortKey: 20171231 });
    expect(antecedentDate('2017-02')).toEqual({ precision: 'month', dateDisplay: '02/2017', sortKey: 20170231 });
    expect(antecedentDate('2017-02-14')).toEqual({ precision: 'date', dateDisplay: '14/02/2017', sortKey: 20170214 });
    expect(antecedentDate(null)).toEqual({ precision: 'date', dateDisplay: '', sortKey: 0 });
  });
});
