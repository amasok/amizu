import type { Vec3 } from '@amizu/pattern';
import {
  DirectionalLight,
  HemisphereLight,
  type Object3D,
  PerspectiveCamera,
  Raycaster,
  Scene,
  Vector2,
  Vector3,
  WebGLRenderer,
} from 'three';
import type { Effort, Hit, Mode, Model } from './model.ts';
import {
  between,
  clampLook,
  type Direction,
  distanceFor,
  type FrameBox,
  frameOf,
  type Look,
  whole,
} from './views.ts';

/** `WebGLRenderer` のうち、使う所だけ。テストでは、描いた回数を数えるものに替える */
export interface Renderer {
  setPixelRatio: (ratio: number) => void;
  setSize: (width: number, height: number, updateStyle?: boolean) => void;
  render: (scene: Object3D, camera: PerspectiveCamera) => void;
  dispose: () => void;
  forceContextLoss: () => void;
}
export interface Clock {
  request: (callback: (time: number) => void) => number;
  cancel: (id: number) => void;
}

/** 縦の画角。遠くから見た形に近づけて、写真と比べやすくする */
const ANGLE = (18 * Math.PI) / 180;
const TURN_TIME = 320;

/** 真上と真下からでも、上の向きが決まるカメラを置く */
function aim(camera: PerspectiveCamera, frame: FrameBox, look: Look, aspect: number) {
  const { yaw, pitch, zoom, x, y } = look;
  const distance = distanceFor(frame, ANGLE, aspect);
  const back = new Vector3(
    Math.sin(yaw) * Math.cos(pitch),
    Math.sin(pitch),
    Math.cos(yaw) * Math.cos(pitch),
  );
  const right = new Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
  const up = new Vector3().crossVectors(back, right);
  const target = new Vector3(...frame.center).addScaledVector(right, x).addScaledVector(up, y);
  camera.up.copy(up);
  camera.position.copy(target).addScaledVector(back, distance);
  camera.lookAt(target);
  camera.aspect = aspect;
  camera.zoom = zoom;
  camera.near = Math.max(distance - frame.radius * 3, distance / 100);
  camera.far = distance + frame.radius * 3;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  return distance;
}

function sceneOf(model: Model) {
  const scene = new Scene();
  const camera = new PerspectiveCamera((ANGLE * 180) / Math.PI, 1);
  // どこから見ても、左上の手前から光が当たる
  const key = new DirectionalLight('#ffffff', 2.4);
  key.position.set(-0.6, 0.9, 1);
  key.target.position.set(0, 0, -1);
  camera.add(key, key.target);
  scene.add(camera, model.root, new HemisphereLight('#ffffff', '#b9a9b4', 1.5));
  return { scene, camera };
}

export const makeRenderer = (canvas: HTMLCanvasElement) =>
  new WebGLRenderer({ canvas, antialias: true, alpha: true });

/** 印が隠れたかを 1 回描くごとに調べる手間の上限。手元で 10 ms ほど */
export const EFFORT = 100_000;

/** 1 つの立体を、向きを変えて見る。変わったときだけ描く */
export function createStage(options: {
  renderer: Renderer;
  model: Model;
  look: Direction;
  clock: Clock;
  /** 描いた後に呼ぶ */
  onDraw: () => void;
}) {
  const { renderer, model, clock, onDraw } = options;
  const { scene, camera } = sceneOf(model);
  const frame = frameOf(model.bounds);
  const ray = new Raycaster();
  let look = whole(options.look);
  let size = { width: 0, height: 0 };
  let distance = 1;
  let waiting: number | null = null;
  let move: { from: Look; to: Look; start: number | null } | null = null;
  let isOver = false;

  const draw = (time: number) => {
    waiting = null;
    if (move) {
      move.start ??= time;
      const t = Math.min((time - move.start) / TURN_TIME, 1);
      look = between(move.from, move.to, 1 - (1 - t) ** 3);
      if (t === 1) move = null;
    }
    if (size.width > 0 && size.height > 0) {
      distance = aim(camera, frame, look, size.width / size.height);
      renderer.render(scene, camera);
      onDraw();
    }
    if (move) refresh();
  };
  const refresh = () => {
    if (!isOver) waiting ??= clock.request(draw);
  };
  const setLook = (next: Look) => {
    move = null;
    look = clampLook(next, Math.max(frame.across, frame.along));
    refresh();
  };
  /** 画面の 1 px が、真ん中の所で何 mm か */
  const pixel = (zoom: number) =>
    size.height > 0 ? (2 * distance * Math.tan(ANGLE / 2)) / size.height / zoom : 0;
  /** 画面の点を、`Raycaster` の座標にする */
  const towards = (x: number, y: number) => {
    ray.setFromCamera(new Vector2((2 * x) / size.width - 1, 1 - (2 * y) / size.height), camera);
    return ray;
  };
  /** 作品の中の点が、画面のどこに出るか */
  const locate = (point: Vec3, except: number | null, effort: Effort = { left: EFFORT }) => {
    const at = new Vector3(...point).project(camera);
    const [x, y] = [((at.x + 1) / 2) * size.width, ((1 - at.y) / 2) * size.height];
    return { x, y, isHidden: model.isHidden(towards(x, y), point, except, effort) };
  };

  return {
    look: () => look,
    refresh,
    resize: (width: number, height: number, ratio: number) => {
      size = { width, height };
      renderer.setPixelRatio(ratio);
      renderer.setSize(width, height, false);
      // 大きさを変えると絵が消えるので、すぐに描く
      if (waiting !== null) clock.cancel(waiting);
      draw(performance.now());
    },
    show: (mode: Mode, part: string | null) => {
      model.show(mode, part);
      refresh();
    },
    /** 決まった向きにして、全体を出す。`smoothly` なら、途中も見せる */
    turnTo: (direction: Direction, smoothly: boolean) => {
      const to = whole(direction);
      const isThere = Object.entries(to).every(([key, value]) => look[key as keyof Look] === value);
      if (smoothly && !isThere) {
        move = { from: look, to, start: null };
        refresh();
      } else setLook(to);
    },
    /** 画面の上で (px) 引いた分だけ回す */
    turnBy: (dx: number, dy: number) => {
      const rate = Math.PI / Math.max(Math.min(size.width, size.height), 1);
      setLook({ ...look, yaw: look.yaw - dx * rate, pitch: look.pitch + dy * rate });
    },
    panBy: (dx: number, dy: number) => {
      const by = pixel(look.zoom);
      setLook({ ...look, x: look.x - dx * by, y: look.y + dy * by });
    },
    /** `at` の点 (px) を画面の同じ所に置いたまま、`factor` 倍にする。省くと真ん中 */
    zoomBy: (factor: number, at?: { x: number; y: number }) => {
      const reach = Math.max(frame.across, frame.along);
      const { zoom } = clampLook({ ...look, zoom: look.zoom * factor }, reach);
      const by = pixel(look.zoom) - pixel(zoom);
      const [ox, oy] = at ? [at.x - size.width / 2, at.y - size.height / 2] : [0, 0];
      setLook({ ...look, zoom, x: look.x + ox * by, y: look.y - oy * by });
    },
    hit: (x: number, y: number): Hit | null => model.hit(towards(x, y)),
    locate,
    /** GPU の資源を放し、途中の描き直しもやめる */
    dispose: () => {
      isOver = true;
      if (waiting !== null) clock.cancel(waiting);
      waiting = null;
      model.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}
export type Stage = ReturnType<typeof createStage>;

/** 1 枚だけ描く。呼んだ側が、描いた後に絵を取り出してから片付ける */
export function drawOnce(renderer: Renderer, model: Model, direction: Direction, pixels: number) {
  const { scene, camera } = sceneOf(model);
  renderer.setPixelRatio(1);
  renderer.setSize(pixels, pixels, false);
  aim(camera, frameOf(model.bounds), whole(direction), 1);
  renderer.render(scene, camera);
}
