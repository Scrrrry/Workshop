/**
 * Non-interactive 3D car preview (Three.js r128).
 * Every preset car is shown with the same low-poly model (CAR_MODEL), scaled uniformly to the
 * preset car's real length. If the model can't load, a procedural box primitive is used instead.
 * Coordinate system: car front = +X, up = +Y, car's right side = +Z.
 * Camera azimuth: 0° = straight front, +90° = right side, 180° = rear, −90° = left side.
 * Renders only while the camera animates (keeps the CPU free for the AI model).
 */

const CAR_MODEL = {
  url: 'trabant__-_low_poly_car_model.glb',
  // Direction the model's nose points after the file's own transform (verified with the Front preset).
  // One of '+x', '-x', '+z', '-z'.
  frontAxis: '-z',
  // CC-BY-4.0: credit is shown in the page footer.
  title: 'TRABANT – low poly car model',
  author: 'Jasmin Daniel',
  source: 'https://sketchfab.com/3d-models/trabant-low-poly-car-model-0a79e91d3c3447e19c8c0c3339557a0b',
};
const FRONT_ROTATION = { '+x': 0, '-x': Math.PI, '+z': Math.PI / 2, '-z': -Math.PI / 2 };

/**
 * Lamps of the Trabant 601, as fractions of the model's size (nose = +X, origin = ground centre):
 *   y: 0 (ground) … 1 (roof), z: ±fraction of the width from the centre line.
 * The model has no separate lamp parts, so lamp lenses are added and snapped onto the body surface
 * (a ray is cast along the car's length at y/z; the lens sits on the hit point, facing the surface).
 *  - front: round headlights high in the outer corners of the front, where the wings meet the bonnet
 *  - rear:  tall, narrow vertical tail-light units wrapped around the rear corners
 * Sizes: radius / width as a fraction of the length, height as a fraction of the height.
 */
const LAMPS = {
  front: { shape: 'round', y: 0.47, z: 0.395, radius: 0.025, color: 0xffffff, glow: 0xfff4dc },
  rear:  { shape: 'strip', y: 0.43, z: 0.425, width: 0.022, height: 0.2, color: 0xff1a1a, glow: 0xff2020 },
};
/**
 * Page theme → 3D look. Light page: black car. Dark page: white car.
 * Additive glows only show on a dark background, so the light theme uses normal blending
 * and a pale warm tint for the headlight light (pure white would vanish on the paper colour).
 */
const PREVIEW_THEMES = {
  light: {
    body: 0x0b0b0b, roughness: 0.42, blending: 'normal', line: 0xa39f95,
    frontGlow: 0xffd88a, frontGlowOpacity: 0.75, beam: 0xffcf73, beamOpacity: 0.42,
    redGlowOpacity: 0.8, redPool: 0xff3a24, redPoolOpacity: 0.3,
  },
  dark: {
    body: 0xe9e9e6, roughness: 0.6, blending: 'additive', line: 0x6d6d69,
    frontGlow: 0xfff4dc, frontGlowOpacity: 1, beam: 0xfff6e0, beamOpacity: 0.55,
    redGlowOpacity: 1, redPool: 0xff2a2a, redPoolOpacity: 0.5,
  },
};

const BODY_SHAPES = {
  //            cabin start/end (fraction of length from the front), belt line (fraction of height above body bottom),
  //            roof taper front/rear (fraction of cabin length), front overhang share, open top
  hatch:    { cabinStart: 0.30, cabinEnd: 0.96, belt: 0.52, taperF: 0.32, taperR: 0.10, frontOverhang: 0.52 },
  sedan:    { cabinStart: 0.30, cabinEnd: 0.80, belt: 0.52, taperF: 0.32, taperR: 0.30, frontOverhang: 0.50 },
  coupe:    { cabinStart: 0.32, cabinEnd: 0.90, belt: 0.55, taperF: 0.34, taperR: 0.45, frontOverhang: 0.48 },
  roadster: { cabinStart: 0.44, cabinEnd: 0.68, belt: 0.62, taperF: 0.40, taperR: 0.10, frontOverhang: 0.50, open: true },
  suv:      { cabinStart: 0.27, cabinEnd: 0.97, belt: 0.50, taperF: 0.20, taperR: 0.05, frontOverhang: 0.45 },
};

class CarPreview {
  constructor(container) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputEncoding = THREE.sRGBEncoding;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(26, 1, 0.1, 200);

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x5a5a5a, 0.55));
    const key = new THREE.DirectionalLight(0xffffff, 0.6);
    key.position.set(4, 8, 5);
    this.scene.add(key);
    const fill = new THREE.DirectionalLight(0xffffff, 0.22);
    fill.position.set(-5, 3, -4);
    this.scene.add(fill);

    this.carGroup = new THREE.Group();
    this.scene.add(this.carGroup);
    this.stage = new THREE.Group();     // ground ring + ticks, rebuilt per car size
    this.scene.add(this.stage);

    this.azimuth = 45;
    this.elevation = 9;
    this.anim = null;
    this.dims = { length: 4.5, width: 1.8, height: 1.4 };
    this.car = null;

    // Theme-dependent materials (see setTheme)
    this.theme = 'light';
    this.bodyMat = new THREE.MeshStandardMaterial({ metalness: 0, side: THREE.DoubleSide });   // the model is double-sided
    this.lineMat = new THREE.LineBasicMaterial({ transparent: true, opacity: 0.6 });
    this.themed = [];           // { mat, role } – lamp glows and light on the ground
    this.glows = [];            // { sprite, normal } – lamp halos, faded when seen from behind the lamp
    this.applyTheme();

    // Shared GLB model: loaded once, re-scaled per preset car
    this.modelGroup = new THREE.Group();
    this.modelGroup.visible = false;
    this.scene.add(this.modelGroup);
    this.model = null;          // { size: Vector3 } once loaded
    this.loadModel();

    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
  }

  /* ---------- GLB model ---------- */

  loadModel() {
    if (!THREE.GLTFLoader) return;   // loader script missing → primitive stays
    new THREE.GLTFLoader().load(CAR_MODEL.url, gltf => {
      const inner = gltf.scene;
      inner.rotation.y = FRONT_ROTATION[CAR_MODEL.frontAxis] || 0;   // nose → +X
      const holder = new THREE.Group();
      holder.add(inner);
      holder.updateMatrixWorld(true);

      // Centre on the ground: x/z centred, lowest point at y = 0
      const box = new THREE.Box3().setFromObject(holder);
      const size = box.getSize(new THREE.Vector3());
      const center = box.getCenter(new THREE.Vector3());
      inner.position.set(-center.x, -box.min.y, -center.z);

      // One plain colour instead of the texture (black or white, by theme) – just the form
      inner.traverse(o => {
        if (!o.isMesh) return;
        const old = o.material;
        (Array.isArray(old) ? old : [old]).forEach(m => {
          if (m.map) m.map.dispose();
          m.dispose();
        });
        o.material = this.bodyMat;
      });

      this.addLamps(holder, size);
      this.applyTheme();
      this.modelGroup.add(holder);
      this.model = { size };
      if (this.car) this.setCar(this.car);
    }, undefined, err => {
      console.warn('3D model could not be loaded – using the primitive instead.', err);
    });
  }

  /** Head- and taillights: emissive lamp discs, a soft glow, and real lights that light the floor. */
  addLamps(holder, size) {
    const glowTex = this.radialTexture();

    // Ray-cast onto the body to find where (and which way) a lamp sits on the surface
    holder.updateMatrixWorld(true);
    const meshes = [];
    holder.traverse(o => { if (o.isMesh) meshes.push(o); });
    const ray = new THREE.Raycaster();
    const snap = (y, z, dir) => {
      const out = new THREE.Vector3(dir, 0, 0);
      ray.set(new THREE.Vector3(dir * size.x, y, z), out.clone().negate());
      const hit = ray.intersectObjects(meshes, false)[0];
      if (!hit) return { point: new THREE.Vector3(dir * size.x * 0.5, y, z), normal: out };
      const n = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
      if (n.dot(out) < 0) n.negate();             // model is double-sided: make the normal point outwards
      n.lerp(out, 0.6).normalize();               // follow the surface a little, but mostly face out
      return { point: hit.point, normal: n };
    };

    [['front', 1], ['rear', -1]].forEach(([which, dir]) => {
      const l = LAMPS[which];
      [-1, 1].forEach(side => {
        const { point, normal } = snap(l.y * size.y, side * l.z * size.z, dir);

        // Lamp lens: round headlight or vertical rounded tail-light strip, lying on the body surface
        let geo, glowW, glowH;
        if (l.shape === 'round') {
          const r = l.radius * size.x;
          geo = new THREE.CircleGeometry(r, 32);
          glowW = glowH = r * 4.5;
        } else {
          const w = l.width * size.x, h = l.height * size.y, rr = w * 0.45;
          const s = new THREE.Shape();
          s.moveTo(-w / 2 + rr, -h / 2);
          s.lineTo(w / 2 - rr, -h / 2); s.quadraticCurveTo(w / 2, -h / 2, w / 2, -h / 2 + rr);
          s.lineTo(w / 2, h / 2 - rr);  s.quadraticCurveTo(w / 2, h / 2, w / 2 - rr, h / 2);
          s.lineTo(-w / 2 + rr, h / 2); s.quadraticCurveTo(-w / 2, h / 2, -w / 2, h / 2 - rr);
          s.lineTo(-w / 2, -h / 2 + rr); s.quadraticCurveTo(-w / 2, -h / 2, -w / 2 + rr, -h / 2);
          geo = new THREE.ShapeGeometry(s, 6);
          glowW = w * 5; glowH = h * 1.7;
        }
        const lens = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: l.color, side: THREE.DoubleSide }));
        lens.position.copy(point).addScaledVector(normal, 0.004 * size.x);
        lens.lookAt(lens.position.clone().add(normal));   // geometry faces +Z → turn it to face outwards
        holder.add(lens);

        // Glow halo (hidden by the body when seen from the other end); colour/blending set by theme
        const glowMat = new THREE.SpriteMaterial({ map: glowTex, color: l.glow, transparent: true, depthWrite: false });
        this.themed.push({ mat: glowMat, role: which === 'front' ? 'frontGlow' : 'redGlow' });
        const glow = new THREE.Sprite(glowMat);
        glow.scale.set(glowW, glowH, 1);
        glow.position.copy(point).addScaledVector(normal, 0.03 * size.x);
        holder.add(glow);
        this.glows.push({ sprite: glow, normal: normal.clone() });   // faded by viewing angle in frame()
      });

      // Light cast on the ground: beams ahead, a red glow behind (colour/blending set by theme)
      const floorMat = (tex, role) => {
        const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false });
        this.themed.push({ mat, role });
        return mat;
      };
      if (which === 'front') {
        const beamTex = this.beamTexture();
        [-1, 1].forEach(side => {
          const len = size.x * 0.75;
          const beam = new THREE.Mesh(new THREE.PlaneGeometry(len, size.z * 0.9), floorMat(beamTex, 'beam'));
          beam.rotation.x = -Math.PI / 2;
          beam.position.set(size.x * 0.5 + len / 2 - size.x * 0.02, 0.004 * size.y, side * l.z * size.z);
          holder.add(beam);
        });
      } else {
        const pool = new THREE.Mesh(new THREE.PlaneGeometry(size.x * 0.45, size.z * 1.3), floorMat(glowTex, 'redPool'));
        pool.rotation.x = -Math.PI / 2;
        pool.position.set(-size.x * 0.58, 0.004 * size.y, 0);
        holder.add(pool);
      }
    });
  }

  /** Switches the 3D look to match the page: 'light' → black car, 'dark' → white car. */
  setTheme(name) {
    this.theme = PREVIEW_THEMES[name] ? name : 'light';
    this.applyTheme();
    this.frame();
  }

  applyTheme() {
    const t = PREVIEW_THEMES[this.theme];
    this.bodyMat.color.setHex(t.body);
    this.bodyMat.roughness = t.roughness;
    this.lineMat.color.setHex(t.line);
    const blending = t.blending === 'additive' ? THREE.AdditiveBlending : THREE.NormalBlending;
    const look = {
      frontGlow: [t.frontGlow, t.frontGlowOpacity],
      redGlow: [LAMPS.rear.glow, t.redGlowOpacity],
      beam: [t.beam, t.beamOpacity],
      redPool: [t.redPool, t.redPoolOpacity],
    };
    this.themed.forEach(({ mat, role }) => {
      mat.color.setHex(look[role][0]);
      mat.opacity = look[role][1];
      mat.userData.baseOpacity = look[role][1];   // frame() scales halos by viewing angle
      mat.blending = blending;
      mat.needsUpdate = true;
    });
  }

  /** Headlight beam on the ground: bright at the car, fading with distance and widening sideways. */
  beamTexture() {
    const w = 256, h = 128;
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d');
    const img = g.createImageData(w, h);
    for (let x = 0; x < w; x++) {
      const t = x / (w - 1);                       // 0 at the car → 1 far away
      const along = Math.pow(1 - t, 1.6) * Math.min(1, t * 12);
      const spread = 0.12 + 0.38 * t;              // beam widens with distance
      for (let y = 0; y < h; y++) {
        const d = (y / (h - 1) - 0.5) / spread;
        const a = along * Math.exp(-d * d * 2.2);
        const i = (y * w + x) * 4;
        img.data[i] = img.data[i + 1] = img.data[i + 2] = 255;
        img.data[i + 3] = 255 * a;   // transparent where there is no light (canvas is see-through)
      }
    }
    g.putImageData(img, 0, 0);
    return new THREE.CanvasTexture(c);
  }

  radialTexture() {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const g = c.getContext('2d');
    const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.25, 'rgba(255,255,255,0.55)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 128, 128);
    return new THREE.CanvasTexture(c);
  }

  /* ---------- car geometry ---------- */

  setCar(car) {
    this.car = car;
    this.disposeGroup(this.carGroup);
    this.disposeGroup(this.stage);

    if (this.model) {
      // Same model for every car, scaled uniformly to the car's real length
      const s = car.dims.length / this.model.size.x;
      this.modelGroup.scale.setScalar(s);
      this.modelGroup.visible = true;
      this.dims = { length: car.dims.length, width: this.model.size.z * s, height: this.model.size.y * s };
      this.buildStage(this.dims.length, this.dims.width);
      this.frame();
      return;
    }
    this.modelGroup.visible = false;
    this.buildPrimitive(car);
  }

  /** Fallback: procedural box car in the preset's proportions. */
  buildPrimitive(car) {
    const { length: L, width: W, height: H, wheelbase: WB } = car.dims;
    const shape = BODY_SHAPES[car.body] || BODY_SHAPES.hatch;
    this.dims = car.dims;

    const paint = new THREE.MeshStandardMaterial({ color: new THREE.Color(car.color).convertSRGBToLinear(), roughness: 0.42, metalness: 0.25 });
    const glass = new THREE.MeshStandardMaterial({ color: 0x1a222c, roughness: 0.15, metalness: 0.6 });
    const black = new THREE.MeshStandardMaterial({ color: 0x18191b, roughness: 0.8 });
    const rimMat = new THREE.MeshStandardMaterial({ color: 0xb9bcc2, roughness: 0.35, metalness: 0.8 });
    const headMat = new THREE.MeshBasicMaterial({ color: 0xfff6dc });
    const tailMat = new THREE.MeshBasicMaterial({ color: 0xd2202a });

    const r = Math.min(0.42, Math.max(0.3, H * 0.235));   // wheel radius
    const y0 = r * 0.55;                                    // body bottom
    const beltY = y0 + (H - y0) * shape.belt;

    // Lower body: box with the top edges pulled in (soft nose and tail)
    const lower = new THREE.BoxGeometry(L, beltY - y0, W, 6, 2, 2);
    this.shapeVertices(lower, (v, top) => {
      if (top) { v.x *= 0.94; v.z *= 0.97; }
      else { v.x *= 0.985; }
    });
    const lowerMesh = new THREE.Mesh(lower, paint);
    lowerMesh.position.y = (y0 + beltY) / 2;
    this.carGroup.add(lowerMesh);

    // Cabin / greenhouse
    const cabStartX = L / 2 - shape.cabinStart * L;
    const cabEndX = L / 2 - shape.cabinEnd * L;
    const cl = cabStartX - cabEndX;
    const cx = (cabStartX + cabEndX) / 2;
    if (!shape.open) {
      const ch = H - beltY;
      const cab = new THREE.BoxGeometry(cl, ch, W * 0.9, 2, 1, 1);
      this.shapeVertices(cab, (v, top) => {
        if (!top) return;
        if (v.x > 0) v.x -= shape.taperF * cl; else v.x += shape.taperR * cl;
        v.z *= 0.8;
      });
      const cabMesh = new THREE.Mesh(cab, glass);
      cabMesh.position.set(cx, beltY + ch / 2, 0);
      this.carGroup.add(cabMesh);
      // roof panel in body colour
      const roofL = cl * (1 - shape.taperF - shape.taperR) * 0.92;
      const roof = new THREE.Mesh(new THREE.BoxGeometry(roofL, 0.04, W * 0.9 * 0.8 * 0.94), paint);
      roof.position.set(cx + (shape.taperR - shape.taperF) * cl / 2, H - 0.01, 0);
      this.carGroup.add(roof);
    } else {
      // Roadster: raked windshield + headrests, open cockpit
      const wsH = (H - beltY) * 1.05;
      const ws = new THREE.Mesh(new THREE.BoxGeometry(0.04, wsH, W * 0.82), glass);
      ws.position.set(cabStartX - 0.18, beltY + wsH / 2 * 0.8, 0);
      ws.rotation.z = 0.75;
      this.carGroup.add(ws);
      const tub = new THREE.Mesh(new THREE.BoxGeometry(cl * 0.85, 0.06, W * 0.78), black);
      tub.position.set(cx, beltY - 0.02, 0);
      this.carGroup.add(tub);
      [-1, 1].forEach(s => {
        const hr = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.28, 0.32), black);
        hr.position.set(cabEndX + 0.25, beltY + 0.16, s * W * 0.2);
        this.carGroup.add(hr);
      });
    }

    // Wheels
    const fo = (L - WB) * shape.frontOverhang;
    const xf = L / 2 - fo;
    const xr = xf - WB;
    const tyreW = Math.min(0.28, W * 0.13);
    const tyreGeo = new THREE.CylinderGeometry(r, r, tyreW, 32);
    const rimGeo = new THREE.CylinderGeometry(r * 0.62, r * 0.62, tyreW + 0.01, 24);
    [xf, xr].forEach(x => [-1, 1].forEach(s => {
      const z = s * (W / 2 - tyreW / 2 + 0.01);
      const tyre = new THREE.Mesh(tyreGeo, black);
      tyre.rotation.x = Math.PI / 2;
      tyre.position.set(x, r, z);
      const rim = new THREE.Mesh(rimGeo, rimMat);
      rim.rotation.x = Math.PI / 2;
      rim.position.set(x, r, z + s * 0.005);
      this.carGroup.add(tyre, rim);
    }));

    // Lights & grille (make front/rear readable at a glance)
    const lampY = beltY - (beltY - y0) * 0.22;
    const lampZ = W * 0.33;
    const frontX = L / 2 * 0.94 + 0.015;
    const rearX = -L / 2 * 0.94 - 0.015;
    [-1, 1].forEach(s => {
      const hl = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.09, W * 0.2), headMat);
      hl.position.set(frontX - 0.02, lampY, s * lampZ);
      const tl = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.08, W * 0.22), tailMat);
      tl.position.set(rearX + 0.02, lampY + 0.02, s * lampZ);
      this.carGroup.add(hl, tl);
    });
    const grille = new THREE.Mesh(new THREE.BoxGeometry(0.06, (beltY - y0) * 0.32, W * 0.42), black);
    grille.position.set(L / 2 * 0.985, y0 + (beltY - y0) * 0.3, 0);
    this.carGroup.add(grille);
    // Side mirrors
    [-1, 1].forEach(s => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.09, 0.16), paint);
      m.position.set(cabStartX - 0.15, beltY + 0.08, s * (W / 2 + 0.06));
      this.carGroup.add(m);
    });

    this.buildStage(L, W);
    this.frame();
  }

  /** Ground: soft shadow, a ring with 45° ticks and a marker showing the "front" direction. */
  buildStage(L, W) {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const g = c.getContext('2d');
    const grad = g.createRadialGradient(64, 64, 4, 64, 64, 64);
    grad.addColorStop(0, 'rgba(0,0,0,0.45)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 128, 128);
    const shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(L * 1.35, W * 1.7),
      new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false }),
    );
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = 0.002;
    this.stage.add(shadow);


    const R = L * 0.75;
    const ringPts = [];
    for (let i = 0; i <= 96; i++) {
      const a = (i / 96) * Math.PI * 2;
      ringPts.push(new THREE.Vector3(Math.cos(a) * R, 0.003, Math.sin(a) * R));
    }
    this.stage.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(ringPts), this.lineMat));
    for (let deg = 0; deg < 360; deg += 45) {
      const a = deg * Math.PI / 180;
      const len = deg % 90 === 0 ? 0.35 : 0.2;
      const pts = [
        new THREE.Vector3(Math.cos(a) * R, 0.003, Math.sin(a) * R),
        new THREE.Vector3(Math.cos(a) * (R + len), 0.003, Math.sin(a) * (R + len)),
      ];
      this.stage.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), this.lineMat));
    }
    // front marker: small triangle on the ring in front of the car
    const tri = new THREE.Shape();
    tri.moveTo(0.22, 0); tri.lineTo(-0.1, 0.13); tri.lineTo(-0.1, -0.13); tri.lineTo(0.22, 0);
    const marker = new THREE.Mesh(new THREE.ShapeGeometry(tri), new THREE.MeshBasicMaterial({ color: 0xee4b2b }));
    marker.rotation.x = -Math.PI / 2;
    marker.position.set(R + 0.5, 0.004, 0);
    this.stage.add(marker);
  }

  shapeVertices(geo, fn) {
    const pos = geo.attributes.position;
    const v = new THREE.Vector3();
    const maxY = geo.parameters.height / 2;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i);
      fn(v, v.y > maxY - 1e-6);
      pos.setXYZ(i, v.x, v.y, v.z);
    }
    geo.computeVertexNormals();
  }

  disposeGroup(group) {
    group.traverse(o => {
      if (o.geometry) o.geometry.dispose();
      if (o.material && o.material !== this.lineMat && o.material !== this.bodyMat) {   // shared theme materials stay
        if (o.material.map) o.material.map.dispose();
        o.material.dispose();
      }
    });
    group.clear();
  }

  /* ---------- camera ---------- */

  /** Animates the camera to an azimuth (degrees), taking the shortest way round. */
  setAzimuth(target, animate = true) {
    let delta = ((target - this.azimuth) % 360 + 540) % 360 - 180;
    if (!animate || Math.abs(delta) < 0.01) {
      this.azimuth = target;
      this.frame();
      return;
    }
    const from = this.azimuth;
    const start = performance.now();
    const dur = 500 + Math.abs(delta) * 3;
    const step = now => {
      const t = Math.min(1, (now - start) / dur);
      const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      this.azimuth = from + delta * e;
      this.frame();
      if (t < 1) this.anim = requestAnimationFrame(step);
      else this.azimuth = target;
    };
    cancelAnimationFrame(this.anim);
    this.anim = requestAnimationFrame(step);
  }

  frame() {
    const { length: L, height: H } = this.dims;
    const aspect = this.camera.aspect;
    const halfV = Math.tan((this.camera.fov / 2) * Math.PI / 180);
    // distance so the car (≈1.5×length incl. ring margin) fits both horizontally and vertically
    const dist = Math.max((L * 0.64) / (halfV * aspect), (H * 1.5) / halfV);
    const az = this.azimuth * Math.PI / 180;
    const el = this.elevation * Math.PI / 180;
    this.camera.position.set(
      dist * Math.cos(el) * Math.cos(az),
      dist * Math.sin(el) + H * 0.45,
      dist * Math.cos(el) * Math.sin(az),
    );
    this.camera.lookAt(0, H * 0.42, 0);
    this.fadeGlows();
    this.renderer.render(this.scene, this.camera);
  }


  /** Lamp halos are sprites (always face the camera), so hide each one when its lamp faces away. */
  fadeGlows() {
    if (!this.glows.length) return;
    const p = new THREE.Vector3();
    this.glows.forEach(({ sprite, normal }) => {
      sprite.getWorldPosition(p);
      const toCam = this.camera.position.clone().sub(p).normalize();
      const f = THREE.MathUtils.smoothstep(toCam.dot(normal), -0.05, 0.45);
      sprite.material.opacity = (sprite.material.userData.baseOpacity || 0) * f;
    });
  }
  resize() {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.frame();
  }
}
