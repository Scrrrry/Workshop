/**
 * Exterior views (left/right merged; the mirror toggle chooses which side the 3D preview shows).
 *  - azimuth:   camera angle around the car, 0 = straight front, 180 = straight rear
 *  - hasSide:   the view shows one side of the car → left/right matters (mirroring)
 *  - neighbors: views listed as "similar angles"
 *  - prompts:   CLIP text descriptions; their embeddings are averaged per view
 */
const VIEWS = [
  {
    id: 'front', label: 'Front', azimuth: 0, hasSide: false, neighbors: ['front34'],
    prompts: [
      'a photo of the front of a car, viewed straight on',
      'a car seen directly from the front, symmetrical, both headlights visible',
      'head-on front view of a car facing the camera',
    ],
  },
  {
    id: 'front34', label: 'Front 3/4', azimuth: 45, hasSide: true, neighbors: ['front', 'side'],
    prompts: [
      'a front three-quarter view photo of a car',
      'a car photographed from its front corner, showing the front and one side',
      'a car seen diagonally from the front at a 45 degree angle',
    ],
  },
  {
    id: 'side', label: 'Side', azimuth: 90, hasSide: true, neighbors: ['front34', 'rear34'],
    prompts: [
      'a side profile photo of a car',
      'a car seen exactly from the side, both wheels on one side visible',
      'a car in full profile view',
    ],
  },
  {
    id: 'rear34', label: 'Rear 3/4', azimuth: 135, hasSide: true, neighbors: ['side', 'rear'],
    prompts: [
      'a rear three-quarter view photo of a car',
      'a car photographed from its rear corner, showing the back and one side',
      'a car seen diagonally from behind at a 45 degree angle',
    ],
  },
  {
    id: 'rear', label: 'Rear', azimuth: 180, hasSide: false, neighbors: ['rear34'],
    prompts: [
      'a photo of the back of a car, viewed straight from behind',
      'a car seen directly from the rear, symmetrical, both taillights visible',
      'rear view of a car facing away from the camera',
    ],
  },
];

/** Non-exterior classes – photos that match these best are hidden. */
const OTHER_CLASSES = [
  { id: 'interior', prompts: ['the interior of a car', 'a car dashboard and steering wheel', 'car seats inside the cabin'] },
  { id: 'detail',   prompts: ['a close-up detail of a car', 'a close-up of a car wheel and tyre', 'a close-up of a car headlight', 'a car badge or emblem close-up'] },
  { id: 'engine',   prompts: ['the engine bay of a car', 'a car engine under the open hood'] },
  { id: 'nocar',    prompts: ['a photo of people', 'a building', 'a document or text'] },
  { id: 'distant',  prompts: ['a tiny car far away in the distance', 'a wide landscape photo of a race track with a small car', 'a crowd of cars racing on a track, seen from far away'] },
];

const ALL_CLASSES = [...VIEWS, ...OTHER_CLASSES].map(c => ({ id: c.id, prompts: c.prompts }));
const VIEW_IDS = VIEWS.map(v => v.id);

/**
 * Alternative prompts describing visible cues instead of camera angles
 * (CLIP knows "headlights" and "taillights" better than "three-quarter view").
 * Ids are prefixed with "cue:"; the scorer can use either set.
 */
const CUE_CLASSES = [
  { id: 'cue:front',   prompts: ['a car facing the camera, headlights and front grille in the middle of the photo, no side doors visible', 'the front bumper, grille and both headlights of a car, symmetrical'] },
  { id: 'cue:front34', prompts: ['a car with its headlights, front grille and the side doors visible, the car is angled towards the camera', 'a car pointing diagonally towards the camera, front and side both visible'] },
  { id: 'cue:side',    prompts: ['a car shown from the side, front wheel and rear wheel both visible, all side doors visible, headlights and taillights barely visible', 'a long side view of a car with two wheels, parallel to the camera'] },
  { id: 'cue:rear34',  prompts: ['a car with its taillights, trunk and the side doors visible, the car is angled away from the camera', 'a car pointing diagonally away from the camera, back and side both visible'] },
  { id: 'cue:rear',    prompts: ['a car facing away from the camera, taillights, rear bumper and licence plate in the middle of the photo, no side doors visible', 'the back of a car with both taillights, symmetrical'] },
];

/** Every text class the AI worker embeds (order matters for the cache). */
const TEXT_CLASSES = [...ALL_CLASSES, ...CUE_CLASSES.map(c => ({ id: c.id, prompts: c.prompts }))];
