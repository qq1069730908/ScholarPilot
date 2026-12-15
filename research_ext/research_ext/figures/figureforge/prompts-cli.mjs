import {readFileSync} from 'node:fs';
import {analysisMessages, svgMessages, bitmapMessages} from './prompts.mjs';
import {buildIndex, prepareQuery, rank} from './retrieval.mjs';
import {localEditCrop, localEditInstruction, localRedrawReadInstruction, localRedrawInstruction} from './revision-local.mjs';

const input = JSON.parse(readFileSync(0, 'utf8'));
const steps = {
  analysis: () => analysisMessages(input.ids, input.compact),
  svg: () => svgMessages(input),
  bitmap: () => bitmapMessages(input),
  local_crop: () => localEditCrop(input.width, input.height, input.regions),
  local_edit: () => localEditInstruction(input.instruction, input.patch, 2),
  redraw_read: () => localRedrawReadInstruction(input.instruction),
  redraw_image: () => localRedrawInstruction(input.instruction, input.brief),
  recognition: () => ({
    system: 'You are a meticulous scientific-figure vectorization service. Reconstruct the supplied figure as a complete editable scene, preserving every visible primitive and its geometry. Return STRICT JSON only, never markdown or commentary. Never replace the scene with one full-canvas bitmap; split panels, borders, arrows, text, icons, charts and image regions into separate nodes.',
    prompt: [
      'Trace the source image at ' + input.width + ' by ' + input.height + ' pixels.',
      'Return compact JSON with canvas {width,height} and nodes, ordered back to front.',
      'Each node has a unique id and a type. Use measured pixel coordinates and keep nodes inside the canvas.',
      'rect: x,y,w,h,radius; ellipse: x,y,w,h; line: x,y,x2,y2; path: d; polyline: points,closed;',
      'text: anchorX,y,w,h,text,fontSize,fontFamily,bold,italic,anchor,rotation; image: x,y,w,h,href.',
      'For a text node, anchorX is the horizontal alignment point: the left edge for start, the center for middle, or the right edge for end. Do not also output x for text. y is the top of the text box; w and h are its dimensions. Use anchor start, middle or end.',
      'Use fill, stroke, strokeWidth and dash where visible. Keep every visible block, chart mark, table line, label and connector separately editable.',
      'Use one text node per visible line, preserve its wording and alignment, and keep scripts and fraction bars separate where visibly offset.',
      'Trace connector bends and arrowheads at their actual positions. Preserve rounded corners, palette, and layering.',
      'Only use an image node with an empty href for a genuine photograph crop. Do not embed the complete source or invent unreadable text.',
      input.paper ? 'Paper context for disambiguating visible labels only: ' + String(input.paper).slice(0, 1200) : '',
    ].filter(Boolean).join(' '),
  }),
  retrieval_index: () => {
    const index = buildIndex(input.data);
    index.rows = index.rows.map(row => ({...row, tf: Object.fromEntries(row.tf), title: [...row.title]}));
    return index;
  },
  retrieval_query: () => prepareQuery(input.query, input.idf),
  retrieval_rank: () => {
    const index = input.index;
    for (const row of index.rows) {
      row.tf = new Map(Object.entries(row.tf));
      row.title = new Set(row.title);
    }
    return rank(index, input.query, input.candidates, input.image, input.text)
      .slice(input.cursor, input.cursor + input.limit).map(({i, score, reason}) => ({i, score, reason}));
  },
};
try {
  if (!Object.hasOwn(steps, input.step)) throw Error('Unknown step');
  process.stdout.write(JSON.stringify({value: steps[input.step]()}));
} catch (error) {
  process.stdout.write(JSON.stringify({error: error.message === 'FIGURE_PROMPT_TOO_LONG' ? error.message : 'FIGUREFORGE_PROMPT'}));
}
