import { assemblePattern, type Pattern } from '@amizu/pattern';
import { buildModel, type Model } from './model.ts';
import { drawOnce, makeRenderer } from './stage.ts';
import { DIRECTIONS } from './views.ts';

/** 正面から見た絵を、背景のない PNG にする。WebGL が使えなければ失敗する */
export async function drawPicture(pattern: Pattern, pixels: number): Promise<Blob> {
  const canvas = document.createElement('canvas');
  const renderer = makeRenderer(canvas);
  let model: Model | null = null;
  try {
    model = buildModel(pattern, assemblePattern(pattern));
    model.show('yarn', null);
    drawOnce(renderer, model, DIRECTIONS.front, pixels);
    // 描いた直後でないと、絵は残っていない
    return await new Promise((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('絵にできない'));
      }, 'image/png');
    });
  } finally {
    model?.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  }
}
