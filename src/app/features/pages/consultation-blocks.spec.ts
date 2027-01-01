import { completeBlockOrder, DEFAULT_BLOCK_ORDER, moveBlock } from './consultation-blocks';

describe('ordre des éléments de la consultation', () => {
  it('garde l’ordre d’origine sans réglage', () => {
    for (const none of [null, undefined, [], ['inconnu']]) expect(completeBlockOrder(none)).toEqual([...DEFAULT_BLOCK_ORDER]);
  });

  it('n’oublie et ne double jamais un élément, même si le réglage est incomplet', () => {
    expect(completeBlockOrder(['remarksHtml', 'inconnu', 'remarksHtml', 'motifMainHtml', 'treatmentsHtml', 'testsHtml', 'schemaHtml']))
      .toEqual(['remarksHtml', 'motifMainHtml', 'treatmentsHtml', 'testsHtml', 'dysfunctionHtml', 'schemaHtml']);
    for (const id of DEFAULT_BLOCK_ORDER) {
      expect([...completeBlockOrder([id])].sort()).toEqual([...DEFAULT_BLOCK_ORDER].sort());
      expect(completeBlockOrder(DEFAULT_BLOCK_ORDER.filter((other) => other !== id))).toEqual([...DEFAULT_BLOCK_ORDER]);
    }
  });

  it('monte et descend d’une place, sans sortir de la liste', () => {
    expect(moveBlock(DEFAULT_BLOCK_ORDER, 'schemaHtml', -1).slice(-2)).toEqual(['schemaHtml', 'remarksHtml']);
    expect(moveBlock(DEFAULT_BLOCK_ORDER, 'motifMainHtml', -1)).toEqual([...DEFAULT_BLOCK_ORDER]);
    expect(moveBlock(DEFAULT_BLOCK_ORDER, 'schemaHtml', 1)).toEqual([...DEFAULT_BLOCK_ORDER]);
  });
});
