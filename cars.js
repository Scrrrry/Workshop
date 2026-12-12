/**
 * Preset cars.
 *  - categories: Wikimedia Commons categories, searched with `deepcat:` so subcategories
 *                (colours, years, events…) are included, but ONLY this model is returned.
 *                Several categories are fetched in turn (Commons can't OR two deepcat searches).
 *  - body:       shape family for the fallback box primitive (see car3d.js BODY_SHAPES)
 *  - dims:       real dimensions in metres → the shared 3D model is scaled to this length
 */
const PRESET_CARS = [
  {
    id: 'ae86', name: 'Toyota AE86', years: '1983–1987',
    categories: ['Toyota Corolla Levin (E80)', 'Toyota Sprinter Trueno (E80)'],
    body: 'coupe', color: '#e8e6df',
    dims: { length: 4.18, width: 1.63, height: 1.34, wheelbase: 2.40 },
  },
  {
    id: 'e30', name: 'BMW 3 Series (1987)', years: 'E30 · 1982–1994',
    categories: ['BMW E30'],
    body: 'sedan', color: '#1f3b6b',
    dims: { length: 4.33, width: 1.65, height: 1.38, wheelbase: 2.57 },
  },
  {
    id: 'merc190evo', name: 'Mercedes 190 Evo', years: '190 E 2.5-16 Evolution I/II · 1989–1990',
    categories: ['Mercedes-Benz 190 E 2.5-16 Evolution I', 'Mercedes-Benz 190 E 2.5-16 Evolution II'],
    body: 'sedan', color: '#2b2f36',
    dims: { length: 4.43, width: 1.71, height: 1.36, wheelbase: 2.67 },
  },
  {
    id: 'silvia', name: 'Nissan Silvia', years: 'S13–S15 · 1988–2002',
    categories: ['Nissan Silvia (S13)', 'Nissan Silvia (S14)', 'Nissan Silvia (S15)'],
    body: 'coupe', color: '#c9cbd0',
    dims: { length: 4.47, width: 1.69, height: 1.29, wheelbase: 2.48 },
  },
  {
    id: 'p959', name: 'Porsche 959', years: '1986–1993',
    categories: ['Porsche 959'],
    body: 'coupe', color: '#e9e9e6',
    dims: { length: 4.26, width: 1.84, height: 1.28, wheelbase: 2.30 },
  },
  {
    id: 'trabant', name: 'Trabant', years: '601 · 1964–1990',
    categories: ['Trabant 601'],
    body: 'sedan', color: '#d9d2b8',
    dims: { length: 3.56, width: 1.51, height: 1.44, wheelbase: 2.02 },
  },
];
