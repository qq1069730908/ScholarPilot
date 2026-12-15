import {parseSvgScene, parseEditableSceneResponse, sceneToSvgString, sceneToDrawio,
    sceneToVsdxFiles, buildNativePptx, zipStore, compareEditableRender} from './editable.mjs';

export async function render({svg, answer, image, width, height}) {
  let scene;
  let quality;
  if (svg) {
    scene = parseSvgScene(svg);
  } else {
    const source = document.createElement('canvas');
    source.width = width;
    source.height = height;
    const decoded = new Image();
    decoded.src = image;
    await decoded.decode();
    source.getContext('2d').drawImage(decoded, 0, 0, width, height);
    scene = parseEditableSceneResponse(answer, width, height, {textX: 'anchor'});
    if (!scene.counts.shapes && !scene.counts.text) throw Error('Scene has no editable primitives');
    for (const node of scene.nodes) {
      if (node.type !== 'image') continue;
      if (node.w * node.h > width * height * 0.55) throw Error('Image crop dominates the editable scene');
      const crop = document.createElement('canvas');
      crop.width = Math.max(1, Math.round(node.w));
      crop.height = Math.max(1, Math.round(node.h));
      crop.getContext('2d').drawImage(source, node.x, node.y, node.w, node.h, 0, 0, crop.width, crop.height);
      node.href = crop.toDataURL('image/png');
    }
    svg = sceneToSvgString(scene);
    quality = await compareEditableRender(source, scene);
    delete quality.preview;
    quality.recognitionCounts = scene.recognitionCounts;
  }
  if (!scene?.nodes?.length) throw Error('Editable scene is empty');
  return {
    svg,
    drawio: sceneToDrawio(scene),
    pptx: await binary(await buildNativePptx(scene, zipStore)),
    vsdx: await binary(zipStore(sceneToVsdxFiles(scene, ''))),
    quality,
  };
}

async function binary(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const parts = [];
  for (let index = 0; index < bytes.length; index += 16384) {
    parts.push(String.fromCharCode(...bytes.subarray(index, index + 16384)));
  }
  return btoa(parts.join(''));
}
