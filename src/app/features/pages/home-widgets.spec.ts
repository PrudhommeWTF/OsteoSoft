import { DEFAULT_HOME_LAYOUT, HOME_WIDGETS, HomeLayout, placeWidget, removeWidget } from './home-widgets';

describe('disposition de l’accueil', () => {
  const layout: HomeLayout = { main: ['a', 'b', 'c'], side: ['d'] };

  it('déplace, change de colonne et ajoute sans jamais doubler un widget', () => {
    expect(placeWidget(layout, 'c', 'main', 'a')).toEqual({ main: ['c', 'a', 'b'], side: ['d'] });
    expect(placeWidget(layout, 'a', 'main', 'c')).toEqual({ main: ['b', 'a', 'c'], side: ['d'] });
    expect(placeWidget(layout, 'a', 'side', 'd')).toEqual({ main: ['b', 'c'], side: ['a', 'd'] });
    expect(placeWidget(layout, 'nouveau', 'side', null)).toEqual({ main: ['a', 'b', 'c'], side: ['d', 'nouveau'] });
    expect(placeWidget(layout, 'b', 'main', 'b')).toEqual(layout);
    expect(removeWidget(layout, 'd')).toEqual({ main: ['a', 'b', 'c'], side: [] });
    expect(layout).toEqual({ main: ['a', 'b', 'c'], side: ['d'] });
  });

  it('n’a que des widgets de la banque dans la disposition de départ', () => {
    const ids = HOME_WIDGETS.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...DEFAULT_HOME_LAYOUT.main, ...DEFAULT_HOME_LAYOUT.side].every((id) => ids.includes(id))).toBeTrue();
  });
});
