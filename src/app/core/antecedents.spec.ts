import { ANTECEDENT_GROUPS, antecedentDate, antecedentGroupIndex, antecedentGroupsError, antecedentKey, cleanAntecedentGroups } from './antecedents';

describe('antécédents à cocher', () => {
  it('chaque libellé n’existe que dans un groupe', () => {
    const keys = ANTECEDENT_GROUPS.flatMap((group) => group.labels.map(antecedentKey));
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('retrouve le groupe d’un type, sauf s’il est inconnu ou ambigu', () => {
    const index = antecedentGroupIndex(ANTECEDENT_GROUPS);
    expect(index.get('tete')).toBe('Chirurgie');
    expect(index.get('psychologie')).toBeUndefined();
    expect(index.get('cardiologie')).toBeUndefined();
  });

  it('suit la liste du cabinet, et garde le groupe d’origine d’une ligne retirée', () => {
    const index = antecedentGroupIndex([{ title: 'Grossesse', labels: ['Césarienne', 'Péridurale'] }]);
    expect(index.get('peridurale')).toBe('Grossesse');
    expect(index.get('cesarienne')).toBe('Grossesse');
    expect(index.get('entorse')).toBe('Traumatismes');
  });

  it('refuse un groupe sans nom ou vide, et une ligne en double', () => {
    expect(antecedentGroupsError(ANTECEDENT_GROUPS)).toBe('');
    expect(antecedentGroupsError([])).toBe('');
    expect(antecedentGroupsError([{ title: ' ', labels: ['Diabète'] }])).toContain('un nom');
    expect(antecedentGroupsError([{ title: 'Grossesse', labels: [' '] }])).toContain('aucune ligne');
    expect(antecedentGroupsError([{ title: 'A', labels: ['Diabète'] }, { title: 'B', labels: ['diabete '] }])).toContain('écrit deux fois (A et B)');
    expect(cleanAntecedentGroups([{ title: ' A ', labels: [' Diabète', ''] }])).toEqual([{ title: 'A', labels: ['Diabète'] }]);
  });

  it('garde la précision de la date, et accepte l’absence de date', () => {
    expect(antecedentDate('2017')).toEqual({ precision: 'year', dateDisplay: '2017', sortKey: 20171231 });
    expect(antecedentDate('2017-02')).toEqual({ precision: 'month', dateDisplay: '02/2017', sortKey: 20170231 });
    expect(antecedentDate('2017-02-14')).toEqual({ precision: 'date', dateDisplay: '14/02/2017', sortKey: 20170214 });
    expect(antecedentDate(null)).toEqual({ precision: 'date', dateDisplay: '', sortKey: 0 });
  });
});
