// FigureForge ad9e7e31b43a4ba0d1fdee389f4345528d640052, extracted from forge/index.html (MIT).
// See ../UPSTREAM_LICENSE.txt.
import {figureCanvas} from "./aspect-ratio.mjs";

const labels = {overview: '论文总览图', architecture: '方法架构图', pipeline: '流程图', results: '实验结果图', custom: '自定义图'};
const label = key => labels[key.split('.').pop()];
const paperGrounding = 'Transfer only visual organization from references. Every named technology, process step, arrow meaning and chart series must be supported by the approved paper content. Reference diagrams and layout roles are not evidence. Replace a photo or reference-specific mechanism with a paper-supported glyph of the same footprint. Keep the direction and labels of factual comparisons exact; omit ambiguous numbers and axes. Use short English labels. Do not invent modules, metrics, or explanations.';

const TARGETS = {
 overview:{label:label('tg.overview'), img:'Design a publication-quality Figure 1 teaser/overview figure that follows the supplied reference composition',
   instr:'一张论文 Figure 1 总览（teaser）图：表达输入、核心方法与输出/效果的语义关系；模块数量、分区方式、阅读方向与信息密度以参考图设计契约为准。'},
 architecture:{label:label('tg.architecture'), img:'Design a publication-quality method architecture figure that follows the supplied reference composition',
   instr:'一张方法架构图：展示模型内部组件、层次结构、数据流与连接关系；组件数量、嵌套关系、分区和阅读方向以参考图设计契约为准。'},
 pipeline:{label:label('tg.pipeline'), img:'Design a publication-quality pipeline/process figure that follows the supplied reference composition',
   instr:'一张 pipeline 流程图：表达从输入到输出的阶段关系、分支、循环或反馈；阶段布局、方向、容器和箭头组织以参考图设计契约为准。'},
 results:{label:label('tg.results'), img:'Design a publication-quality results figure that follows the supplied reference composition',
   instr:'一张结果展示图：呈现样本、方法、指标和对比关系；面板组织、图表类型、分组方式、图例与阅读方向以参考图设计契约为准。'},
 custom:{label:label('tg.custom'), img:'Design a publication-quality scientific figure that follows the supplied reference composition', instr:''},
};

const ANALYZE_SYS = 'You are an expert scientific-figure design analyst. You receive several top-conference figures of the SAME target visual type. Infer the shared visual grammar across all supplied figures: recurring panel divisions, density, element counts, borders, arrows, palette, typography and hierarchy. Do not treat any single figure as a layout master and do not copy a particular figure. Return STRICT JSON only.';

function buildAnalyzePrompt(n, idList){
  const ids = (idList||[]).join(', ');
  return `Here are ${n} top-conference paper figures, all of the target visual type for the figure I want to design.
Analyze the COMMON VISUAL GRAMMAR across all supplied images and return one JSON object with EXACTLY these keys:
{"density":{"containers":0,"modulesPerPanel":0,"solidBorders":0,"dashedBorders":0,"connectors":0,"boxFillPercent":0,
            "nesting":"the levels, e.g. panel > 6 module boxes > each holds an icon or mini chart",
            "variety":"the kinds of visual modules present and how neighbouring modules differ",
 "fill":"one sentence describing how fully the typical boxes are occupied"},
 "strokes":{"box":0,"arrow":0,"connector":0},
 "typography":{"title":0,"panelHeader":0,"label":0,"note":0},
 "palette":{"background":"#hex","primary":"#hex","accent":"#hex","neutral":"#hex","others":["#hex"]},
 "layout":"how the canvas is divided (number/arrangement of panels) and reading direction",
 "panels":[{"name":"panel name","role":"what this panel shows","x":0,"y":0,"w":0,"h":0}],
 "layoutBlueprint":[{"id":"zone-1","role":"what this concrete zone or slot contains","x":0,"y":0,"w":0,"h":0,"moduleCount":0,"occupancy":0,"moduleKinds":["icon","chart"],"nesting":"local nesting","flow":"local reading direction"}],
 "topology":{"anchor":"the recurring composition grammar shared by the figures","zones":"relative columns/rows and nesting that recur","flow":"reading direction and connector routes","spacing":"gaps, margins and whitespace rhythm"},
 "styleFingerprint":{"background":"surface treatment","panelShape":"corner radius and container treatment","moduleShape":"module box treatment","iconStyle":"icon/illustration language","arrowStyle":"arrow and connector language","textTreatment":"title, header and label treatment"},
 "elements":"recurring visual elements: box styles, arrow types, icon/illustration conventions",
 "hierarchy":"information hierarchy: what is emphasised and how",
 "representative":["ids of the 2-4 figures that best represent the shared composition and richest detail; select them by commonality, not upload order"],
 "imageRefIds":["ids of 1-3 figures that are the strongest visual anchors for a bitmap model"],
 "refinedPrompt":"a detailed self-contained English description of what is drawn: each panel and its contents, the module blocks and their connections, arrow directions and flow, the visual levels, and the icon or illustration style"}
Rules: output JSON only, no markdown or commentary.
Infer the shared grammar from all figures; do not average them into a bland layout, but do not copy any one composition. The output must be a fresh paper-specific composition that mirrors the recurring density and element vocabulary.
panels: 3-5 entries whenever the references support that density. x/y/w/h are integers in a 1600x900 coordinate space with the origin at the top-left; they must not overlap and must stay inside 1600x900. Preserve recurring relative arrangements and reading directions while allowing a new composition.
layoutBlueprint: derive 6-16 concrete zones, grouping frames or module slots from the recurring patterns across the figures. Coordinates are integers in the same 1600x900 space. Preserve common nesting and connector routes, while allowing new content and arrangement. Every zone should contain a meaningful image, formula, chart, matrix, icon or other visual module; avoid conspicuous empty boxes. moduleCount is the number of distinct visual modules in that zone; occupancy is the approximate percent of its area occupied by meaningful content; moduleKinds names the visible kinds (icon, chart, matrix, photo, formula, flow strip, table, diagram fragment, etc.).
palette: every value MUST be a real #rrggbb hex string.
typography: integer pixel sizes for a 1600x900 canvas (title 36-56, panelHeader 26-36, label 20-30, note 16-22).
strokes: integer pixel widths (box 2-4, arrow 2-4, connector 1-3).
density: COUNT what you actually see, as integers. Use the median only for genuinely shared quantities; keep the strongest recurring topology and density when the figures differ materially — never report 0 for something you can see:
  containers  how many outer panel/container boxes one typical figure has,
  modulesPerPanel  how many module boxes are drawn inside ONE panel,
  solidBorders and dashedBorders  how many borders use each style in that figure,
  connectors  how many separate arrows or connection lines it has,
  boxFillPercent  roughly what share of a module box's area is covered by content (0-100),
  nesting  describe the levels in order, e.g.
    "section > grouping frame > 4 module boxes > each holds an icon or mini chart";
    say how many levels a typical section has and whether grouping frames appear inside sections.
  variety  name the KINDS of element these figures use inside boxes (icons, small charts, formulas,
    matrices, diagram fragments, photo thumbnails, flow strips, tables) and how neighbours differ,
    plus any element that sits outside the sections such as a legend, a dataset icon, a side inset
    or a result thumbnail. The generator uses this list as its vocabulary.
  fill  one sentence on how FULL the boxes are in these figures — how much of a typical box is
    occupied by its element — so fullness is matched without resorting to copies.
representative: use the figure ids EXACTLY as listed below, 2-4 of them, no indices. Select figures that best expose the shared grammar and complementary details, regardless of upload order.
imageRefIds: choose 1-3 figures that collectively show the shared panel, palette and element language; do not force the first supplied id and do not select a visually incompatible outlier.
Available figure ids: ${ids}
topology, styleFingerprint and refinedPrompt must describe visible layout and styling, not the paper's scientific claims. refinedPrompt should be 120-180 concrete English words about panels, arrows, palette, spacing, hierarchy and illustration language. It is used as a visual guide, not as a request to copy reference labels. Keep the prose compact so the whole JSON answer fits in one response.`;
}

function imageStyleText(j){
  if(!j) return '';
  const rows = [];
  rows.push('- reference role: merge the common visual grammar across all selected figures. Preserve recurring panel divisions, density, element counts, nesting, whitespace rhythm, palette, border shapes and arrow language; create a new composition instead of copying one figure.');
  const pal = j.palette;
  if(pal && !Array.isArray(pal) && typeof pal === 'object'){
    const used = ['background','primary','accent','neutral'].filter(k=>pal[k]).map(k=>`${k} ${pal[k]}`);
    const extra = Array.isArray(pal.others) ? pal.others.join(', ') : '';
    if(used.length || extra) rows.push(`- palette: ${used.concat(extra?[extra]:[]).join(', ')}`);
  } else if(Array.isArray(pal) && pal.length){
    rows.push(`- palette: ${pal.join(', ')}`);
  }
  const ty = j.typography;
  if(ty && typeof ty === 'object'){
    const scale = ['title','panelHeader','label','note'].filter(k=>ty[k]!=null).map(k=>`${k} ${ty[k]}px`);
    if(scale.length) rows.push(`- type scale: ${scale.join(', ')} (keep this hierarchy: the title clearly largest, panel headers next, then labels, then small notes)`);
  }
  const st = j.strokes;
  if(st && typeof st === 'object'){
    const w = ['box','arrow','connector'].filter(k=>st[k]!=null).map(k=>`${k} ${st[k]}px`);
    if(w.length) rows.push(`- stroke weights: ${w.join(', ')}`);
  }
  const dn = j.density;
  if(dn && typeof dn === 'object'){
    const bits = [];
    if(dn.containers != null) bits.push(`${dn.containers} container boxes`);
    if(dn.modulesPerPanel != null) bits.push(`${dn.modulesPerPanel} module boxes per panel`);
    if(dn.solidBorders != null || dn.dashedBorders != null)
      bits.push(`${dn.solidBorders||0} solid and ${dn.dashedBorders||0} dashed borders`);
    if(dn.connectors != null) bits.push(`${dn.connectors} separate arrows/connectors`);
    if(dn.boxFillPercent != null) bits.push(`boxes about ${dn.boxFillPercent}% filled with content`);
    if(dn.variety != null) bits.push(`visual variety target: ${dn.variety}`);
    if(dn.fill != null) bits.push(`overall canvas fill target: ${dn.fill}`);
    if(bits.length) rows.push(`- counted in a typical reference figure: ${bits.join(', ')} — match these counts`);
    if(dn.nesting) rows.push(`- nesting: ${dn.nesting}`);
  }
  if(j.elements) rows.push(`- recurring elements: ${j.elements}`);
  if(j.hierarchy) rows.push(`- hierarchy: ${j.hierarchy}`);
  if(j.layout) rows.push(`- panel division and reading direction: ${j.layout}`);
  if(j.topology && typeof j.topology==='object'){
    const top = [];
    if(j.topology.anchor) top.push('anchor: '+j.topology.anchor);
    if(Array.isArray(j.topology.zones)) top.push('zones: '+j.topology.zones.join(' | '));
    if(j.topology.flow) top.push('flow: '+j.topology.flow);
    if(j.topology.spacing) top.push('spacing: '+j.topology.spacing);
    if(top.length) rows.push('- shared topology (preserve recurring relationships while composing fresh content; do not invent a generic sparse grid): '+top.join('; '));
  }
  if(j.styleFingerprint && typeof j.styleFingerprint==='object'){
    const sf = ['background','panelShape','moduleShape','iconStyle','arrowStyle','textTreatment'].filter(k=>j.styleFingerprint[k]).map(k=>k+': '+j.styleFingerprint[k]);
    if(sf.length) rows.push('- style fingerprint: '+sf.join('; '));
  }
  if(Array.isArray(j.panels) && j.panels.length){
    const names = j.panels.slice(0,8).map(p=>{
      const name=[p.name,p.role].filter(Boolean).join(' — ');
      const geo=(p.x!=null&&p.y!=null&&p.w!=null&&p.h!=null) ? ' @ '+Math.round(p.x/1600*100)+'%,'+Math.round(p.y/900*100)+'% size '+Math.round(p.w/1600*100)+'%x'+Math.round(p.h/900*100)+'%' : '';
      return name+geo;
    }).filter(Boolean);
    if(names.length) rows.push(`- panels: ${names.join(' | ')}`);
  }
  if(Array.isArray(j.layoutBlueprint) && j.layoutBlueprint.length){
    const blueprint = j.layoutBlueprint.slice(0,16).map((z,i)=>{
      if(!z || typeof z!=='object') return '';
      const vals=[z.x,z.y,z.w,z.h];
      const geo=vals.every(v=>Number.isFinite(Number(v)))
        ? ` @ x=${Math.round(Number(z.x))} y=${Math.round(Number(z.y))} w=${Math.round(Number(z.w))} h=${Math.round(Number(z.h))}` : '';
      const kinds=Array.isArray(z.moduleKinds) ? z.moduleKinds.join(', ') : (z.moduleKinds||'');
      return `${i+1}. ${z.id||z.name||('zone-'+(i+1))} role=${z.role||'unspecified'}${geo} modules=${z.moduleCount??'?'} occupancy=${z.occupancy??'?'}%${kinds?' kinds='+kinds:''}${z.nesting?' nesting='+z.nesting:''}${z.flow?' flow='+z.flow:''}`;
    }).filter(Boolean);
    if(blueprint.length) rows.push('- dense shared layout blueprint (mirror the recurring panel/module density and element count; every slot must contain a meaningful image, formula, chart, matrix, icon or diagram fragment; adapt zone positions to the new content):\n  '+blueprint.join('\n  '));
  }
  rows.push('- density target: use 3–5 substantial panels with coarse outer borders and fine module borders, mixing solid and dashed lines; fill every module region with meaningful diagrams, mini charts, icons, thumbnails, formulas or short labels and mirror the references\' element count.');
  return rows;
}

function designContractText(j, ratio='16:9'){
  if(!j) return '';
  const canvas=figureCanvas(ratio), scaleY=canvas.height/900;
  const scaledY=value=>Number.isFinite(Number(value)) ? Math.round(Number(value)*scaleY) : value;
  const rows = [];
  rows.push('- layout authority: no single reference is a master. Synthesize the recurring panel divisions, density, element count, palette, border shapes, arrow language and hierarchy across all selected figures into a fresh composition.');
  if(j.layout) rows.push(`- canvas & panel division (adapt to ${canvas.width}x${canvas.height}, ${ratio}): ${String(j.layout).replace(/1600\s*[×x]\s*900|16\s*:\s*9/gi, match => match.includes(':') ? ratio : `${canvas.width}x${canvas.height}`)}`);
  if(j.topology && typeof j.topology==='object'){
    const top=[];
    if(j.topology.anchor) top.push('anchor: '+j.topology.anchor);
    if(Array.isArray(j.topology.zones)) top.push('zones: '+j.topology.zones.join(' | '));
    if(j.topology.flow) top.push('flow: '+j.topology.flow);
    if(j.topology.spacing) top.push('spacing: '+j.topology.spacing);
    if(top.length) rows.push('- shared topology (highest priority, while allowing fresh content and arrangement): '+top.join('; '));
  }
  if(j.styleFingerprint && typeof j.styleFingerprint==='object'){
    const sf=['background','panelShape','moduleShape','iconStyle','arrowStyle','textTreatment'].filter(k=>j.styleFingerprint[k]).map(k=>k+'='+j.styleFingerprint[k]);
    if(sf.length) rows.push('- style fingerprint: '+sf.join('; '));
  }
  if(Array.isArray(j.panels) && j.panels.length){
    const panels = j.panels.slice(0,8).map(p=>{
      const bits = [p.name, p.role].filter(Boolean).join(' / ');
      const geo = (p.x!=null && p.y!=null && p.w!=null && p.h!=null)
        ? ` x=${p.x} y=${scaledY(p.y)} w=${p.w} h=${scaledY(p.h)}` : '';
      return `${bits}${geo}`;
    });
    rows.push(`- panel geometry (canvas ${canvas.width}x${canvas.height}, origin top-left): ${panels.join(' | ')}`);
  }
  if(Array.isArray(j.layoutBlueprint) && j.layoutBlueprint.length){
    const blueprint=j.layoutBlueprint.slice(0,16).map((z,i)=>{
      if(!z || typeof z!=='object') return '';
      const vals=[z.x,z.y,z.w,z.h];
      const geo=vals.every(v=>Number.isFinite(Number(v)))
        ? ` @ x=${Math.round(Number(z.x))} y=${scaledY(z.y)} w=${Math.round(Number(z.w))} h=${scaledY(z.h)}` : '';
      const kinds=Array.isArray(z.moduleKinds) ? z.moduleKinds.join(', ') : (z.moduleKinds||'');
      return `${i+1}. ${z.id||z.name||('zone-'+(i+1))} role=${z.role||'unspecified'}${geo} modules=${z.moduleCount??'?'} occupancy=${z.occupancy??'?'}%${kinds?' kinds='+kinds:''}${z.nesting?' nesting='+z.nesting:''}${z.flow?' flow='+z.flow:''}`;
    }).filter(Boolean);
    if(blueprint.length) rows.push('- dense shared blueprint (mirror recurring zone density, nesting and element counts; every zone must contain a concrete visual module):\n  '+blueprint.join('\n  '));
  }
  const pal = j.palette;
  if(pal){
    if(Array.isArray(pal)) rows.push(`- palette (use these exact hex values): ${pal.join(', ')}`);
    else if(typeof pal === 'object'){
      const used = ['background','primary','accent','neutral'].filter(k=>pal[k]).map(k=>`${k}=${pal[k]}`);
      const extra = Array.isArray(pal.others) ? pal.others.join(', ') : '';
      rows.push(`- palette (use these exact hex values): ${used.concat(extra?[extra]:[]).join(', ')}`);
    } else rows.push(`- palette: ${pal}`);
  }
  const ty = j.typography;
  if(ty && typeof ty === 'object'){
    const t = ['title','panelHeader','label','note'].filter(k=>ty[k]!=null).map(k=>`${k} ${ty[k]}px`);
    if(t.length) rows.push(`- type scale (px, on a ${canvas.width}x${canvas.height} canvas): ${t.join(', ')}`);
  }
  const st = j.strokes;
  if(st && typeof st === 'object'){
    const s = ['box','arrow','connector'].filter(k=>st[k]!=null).map(k=>`${k} ${st[k]}px`);
    if(s.length) rows.push(`- stroke widths: ${s.join(', ')}`);
  }
  if(j.elements) rows.push(`- recurring elements: ${j.elements}`);
  if(j.hierarchy) rows.push(`- information hierarchy: ${j.hierarchy}`);
  if(j.density && typeof j.density==='object'){
    const d=[];
    if(j.density.variety!=null) d.push('variety='+j.density.variety);
    if(j.density.fill!=null) d.push('fill='+j.density.fill);
    if(d.length) rows.push('- density targets: '+d.join(', '));
  }
  rows.push('- composition priority: preserve the shared topology and fill its module regions densely; no conspicuous empty panels or unused white areas.');
  return rows.join('\n');
}

function buildPrompt(content, layoutGuide, refIds, context){
  const {width, height} = figureCanvas(context.ratio);
  const targetInfo = generationIntent(context);
  const useIds = refIds;
  const refLines = useIds.map((id,idx)=>{
    const f = context.references.find(item => item.id === id) || {id, title: id, venue: '', year: '', pattern: ''};
    // Follows the UI language; this was hardcoded Chinese, so an English session
    // still injected Chinese instructions into an English-generation prompt.
    return tt('ref.note',{i:idx+1, t:f.title, v:String(f.venue || '').toUpperCase(), y:f.year, p:f.pattern, id:f.id});
  }).join('\n');
  const guide = layoutGuide
    ? `## Design contract (shared visual grammar — synthesize recurring structure across all references)\n没有单一母版。必须从所有参考图提取反复出现的面板划分、相对密度、嵌套分组、模块槽位、连接线拓扑、配色和层级，再生成一张内容全新的图；不要按上传顺序偏向第一张，也不要把任意一张图整图照抄。\n${layoutGuide}\n\n`
    : '';
  return `你是顶尖 ML 论文的配图设计师。
${guide}${targetInfo}

我的论文内容：
${content}

${refLines}

请输出一张完整、可编辑的 SVG（viewBox ${width}x${height}，白色背景）。设计契约和参考图中识别出的共同拓扑、相对比例、模块密度、配色、线型、间距和阅读方向是最高优先级；不要把第一张参考图当成整图母版，也不要照抄任何一张图的具体内容。方块/箭头/文字标签对齐；面板外框线明显粗于内部模块框，并用虚线区分可选/概念/重复的块；不得出现 lorem ipsum 或占位数字。
若上面的设计契约给出了面板坐标与字号，请直接按其数值排版，不要自行改变比例。
保持参考图的整体阅读路径和层级，在定义好的每个模块区域中填入有意义的结构：小型流程、网络/模型图、数据表、迷你图表、缩略图、图例、短标签或局部放大，不要留下明显的大块空白；保留有意的边距和分组间隙。内容丰富度和排版覆盖率优先于长文字的逐字准确，文字用可编辑的英文短标签或短语即可，后续会在步骤四校正。把重复样式放进 <defs> 复用；为控制长度，元素总量保持合理，务必在一次输出内以 </svg> 正常结尾。
布局硬性要求（会自动检查）：所有可见文字必须完全落在 x=0..${width}、y=0..${height} 之内；任何标签的文字宽度不得超过它所处方块的宽度（放不下就缩短文字、减小字号或加宽方块）；不同标签的文字包围盒不得相互重叠。
硬性要求：SVG 中所有可见文字（面板标题、模块名、坐标轴、图例、注释）必须全部使用英文短语，严禁出现任何中文字符；数字与标签需与论文内容一致。

可编辑导出契约（必须遵守）：
- 每个可见元素都要有稳定唯一的 id，并添加 data-role 与 data-editable="true"；
- 所有可见标签必须使用 <text>，禁止把文字转成 path、图片或轮廓；
- 只使用 rect/roundRect/ellipse/circle/line/path/polygon/polyline/image/text 等基础 SVG 元素，避免 mask、filter、复杂 clipPath；
- 连接线、箭头和模块保持清晰的 z-order，背景与装饰不要盖住文字；
- 固定 viewBox="0 0 ${width} ${height}"，不要把整张图嵌入单张位图；
- 输出前检查所有文字与图形都在画布内，并以 </svg> 正常结尾。
Output a complete SVG. ALL visible text (panel headers, module names, axes, legends, annotations) MUST be in English — no Chinese characters anywhere. Output only the <svg> code, no explanation.`;
}

const SVG_SYS = 'You are a world-class scientific figure designer. Based on the user paper content and the attached reference figures, output exactly ONE complete, self-contained SVG. Treat the supplied reference-derived design contract as the highest-priority visual constraint: preserve its shared panel topology, relative proportions, nesting, spacing rhythm, density, palette, stroke language and reading direction. Do not force a fixed number of side-by-side panels or a generic grid. Produce a richly populated, publication-quality composition: fill most reference-defined module regions with meaningful diagrams, mini charts, thumbnails, icons, legends or short labels, while preserving intentional gutters and avoiding conspicuous empty areas. Exact wording is secondary to layout richness because labels will be edited later; use short readable English labels and clean editable text slots rather than paragraphs. Preserve editable export semantics: give every visible element a stable id plus data-role and data-editable="true"; keep labels as SVG <text>, use basic shapes and paths, avoid masks/filters/outlined text, use viewBox="0 0 1600 900", and never flatten the whole figure into one bitmap. Output SVG markup only, no explanations or code fences.';

function imagePromptBudget(model){
  // Qwen's documented prompt limits are in tokens; leave room for tokenizer variance.
  if(/qwen-image-2\.0/i.test(model)) return {unit:'tokens',limit:1050};
  if(/qwen-image/i.test(model)) return {unit:'tokens',limit:650};
  // Other gateways do not expose a uniform prompt limit. Use a practical ceiling
  // rather than pretending their image models all share the same token window.
  return {unit:'chars',limit:6000};
}

function imagePromptSize(text,budget){
  if(budget.unit==='chars') return text.length;
  const nonAscii=(text.match(/[^\x00-\x7f]/g)||[]).length;
  return Math.ceil(nonAscii*1.5+(text.length-nonAscii)/3);
}

function fitImagePrompt(text,budget,available){
  if(available<=0) return '';
  if(imagePromptSize(text,budget)<=available) return text;
  let low=0,high=text.length;
  while(low<high){
    const mid=Math.ceil((low+high)/2);
    if(imagePromptSize(text.slice(0,mid),budget)<=available) low=mid;
    else high=mid-1;
  }
  return text.slice(0,low).trimEnd();
}

function prioritizedImagePaper(content,budget,available){
  const paragraphs=String(content||'').split(/\n\s*\n/).map((text,index)=>({text:text.trim(),index})).filter(x=>x.text);
  const score=text=>{
    const head=text.slice(0,120).toLowerCase();
    return (/绘图提示|figure prompt|绘图要求|drawing requirement/.test(head)?100:0)
      +(/方法|流程|pipeline|method|framework|architecture|模块|module|input|output|输入|输出/.test(head)?20:0)
      +(/结果|实验|result|benchmark|metric|性能/.test(head)?10:0)
      -(/^(标题|title|摘要|abstract)[:：]/.test(head)?10:0);
  };
  paragraphs.sort((a,b)=>score(b.text)-score(a.text)||a.index-b.index);
  const selected=[];
  for(const paragraph of paragraphs){
    const remaining=available-imagePromptSize(selected.join('\n\n'),budget);
    const fitted=fitImagePrompt(paragraph.text,budget,remaining-(selected.length?2:0));
    if(fitted) selected.push(fitted);
    if(fitted.length<paragraph.text.length) break;
  }
  return selected.join('\n\n');
}

function compactImageGuide(j){
  if(!j || !Array.isArray(j.layoutBlueprint)) return '';
  const zones=j.layoutBlueprint.slice(0,16).map(z=>{
    if(!z || typeof z!=='object') return '';
    const name=String(z.role||z.name||'content module').replace(/^zone\s*\d+\s*[:：.-]?\s*/i,'').slice(0,80);
    const nums=[z.x,z.y,z.w,z.h].map(Number);
    const position=nums.every(Number.isFinite) ? ` bbox=(${nums.join(',')})` : '';
    const kinds = Array.isArray(z.moduleKinds) ? z.moduleKinds.slice(0, 3).join('/') : '';
    return `${name}${position}${kinds?' '+kinds:''}${z.moduleCount?` ×${z.moduleCount}`:''}`;
  }).filter(Boolean);
  const palette=Array.isArray(j.palette)?j.palette.slice(0,5).join(',')
    : j.palette && typeof j.palette==='object'
      ? ['background','primary','accent','neutral'].map(k=>j.palette[k]).filter(Boolean).slice(0,5).join(',')
      : '';
  return zones.length ? `Internal composition plan, never visible text. bbox=(x,y,width,height) on the source 1600x900 grid; preserve these precise relative positions and sizes when scaling to the selected aspect ratio. Adjust spacing/sizes only as needed to fill the full rectangle with even margins; no missing corner. Never print bbox values, Zone IDs or planning instructions; visible labels must name paper components: ${zones.join(' | ')}.\n${palette?`Palette: ${palette}.\n`:''}` : '';
}

function sketchGuide(style, compact=false) {
  if (!style?.panels?.length) return '';
  const {width,height}=style.canvas;
  const encode=(value,max)=>Math.round(value/max*100);
  const colors=[...new Set(style.panels.flatMap(p=>[p.fill,p.stroke]).concat(style.connections.map(e=>e.color)))];
  const swatch=color=>colors.indexOf(color).toString(36);
  const kinds={panel:'P',group:'G',module:'M',chart:'C',matrix:'X',icon:'I',formula:'F',legend:'L'};
  const rows=style.panels.map(p=>{
    const box=[encode(p.x,width),encode(p.y,height),encode(p.width,width),encode(p.height,height)].join(',');
    const hierarchy=p.parent_id?`<${p.parent_id}`:'';
    if (compact) {
      const frame=p.frame==='dashed'?'d':p.frame==='none'?'n':'s';
      const shape=p.shape==='ellipse'?'e':p.shape==='rect'?'r':'b';
      return `${p.id}${hierarchy} ${kinds[p.kind]||'P'}${shape}${frame} ${box} ${swatch(p.fill)}/${swatch(p.stroke)}`;
    }
    return `${p.id}${hierarchy} ${p.kind||'panel'} ${box} ${p.shape||'rounded'}/${p.frame||'solid'} ${p.fill}/${p.stroke}${p.label?' '+p.label:''}`;
  });
  const edges=style.connections.map(e=>{
    const endpoints=`${e.source}${e.arrow===false?'–':'→'}${e.target}`;
    if (compact) return endpoints+(e.route==='curve'?'~':e.route==='elbow'?'^':'')+(e.line==='dashed'?'*':'');
    return `${endpoints} ${e.route||'straight'}/${e.line||'solid'} ${e.color}${e.label?' '+e.label:''}`;
  });
  if (compact) {
    const editedLabels = [...style.panels, ...style.connections]
      .filter(item => item.label).map(item => `${item.id}=${JSON.stringify(item.label)}`);
    return (editedLabels.length ? `User-edited visible labels: ${editedLabels.join('; ')}.\n` : '')
      + 'Internal placement only (% x,y,w,h; <parent). Node codes P panel, G group, M module, C chart, X matrix, I icon, F formula, L legend; shape e ellipse, r rectangle, b rounded; frame d dashed, n none, s solid. Fill/stroke swatches: '
      +colors.map(color=>`${swatch(color)}=${color}`).join(' ')
      +`\nLinks (^ elbow, ~ curve, * dashed): ${edges.join(' ')}\n${rows.join('; ')}\n`;
  }
  return 'Editable composition (% x,y,width,height). Keep the nested topology and connector directions. These ids and role labels are placement guides, never visible text. User-edited geometry and colors take precedence.\n'
    +`Connectors: ${edges.join('; ')}\n${rows.join(compact?'; ':'\n')}\n`;
}

const tt = (_, f) => 'Reference ' + f.i + ': ' + f.t + ' (' + f.v + ' ' + f.y + ', ' + f.p + ', ' + f.id + ').';
function generationIntent(context) {
  const target = Object.hasOwn(TARGETS, context.target) ? context.target : 'custom';
  const description = target === 'custom' ? context.intent : TARGETS[target].instr;
  return 'Drawing intent / 绘图意图：' + TARGETS[target].label + '\n' + description + '\n';
}
function styleGuide(design, ratio) {
  if (!design) return '';
  const rows = imageStyleText(design);
  const measured = rows.length ? 'Measured from the chosen reference figures — follow these:\n' + rows.join('\n') : '';
  return [measured, designContractText(design, ratio), design.refinedPrompt].filter(Boolean).join('\n\n');
}
export function analysisMessages(ids, compact = false) {
  if (compact) return {
    system: 'You are an expert scientific-figure design analyst. Return only valid JSON.',
    prompt: `Analyze the recurring VISUAL structure of these figures. Use all images. Output one compact JSON object, with no markdown or internal reasoning. Ignore scientific names, values, labels and illustrations specific to the reference papers. Keep the spatial hierarchy, nested groups, different module types, arrows, palette and whitespace. Use integer x,y,w,h on a 1600 x 900 canvas. Use the following shape with the same keys, replacing example values:
{"palette":{"background":"#ffffff","primary":"#dce7f3","accent":"#527098","neutral":"#172554"},"typography":{"title":42,"panelHeader":32,"label":24,"note":16},"strokes":{"box":2,"arrow":2,"connector":1},"layout":"short visual description","panels":[{"name":"left group","x":40,"y":80,"w":620,"h":700}],"sketch":{"nodes":[{"id":"n1","parent":"panel-1","kind":"group","role":"nested section","x":60,"y":110,"w":580,"h":280,"shape":"rect","frame":"dashed","fill":"#ffffff","stroke":"#527098","strokeWidth":2}],"connections":[{"source":"n1","target":"panel-2","route":"elbow","line":"solid","arrow":true,"color":"#527098","width":2}]},"representative":[1,2],"imageRefIds":[1],"refinedPrompt":"concrete visual directions in 50 words"}
Panels appear in reading order and have implicit IDs panel-1, panel-2, etc. Each inner node names its actual visible parent. Use up to 24 distinct inner nodes and 28 connections when visible, including branches and feedback links. Kinds: group, module, chart, matrix, icon, formula, legend. Represent typical positions, density and colors. Return as compact single-line JSON.`,
  };
  const neutral = 'For each panel name, role, layout, topology, element and refinedPrompt, describe only visual roles and geometry. Use phrases such as left data block, repeated processing rows, or narrow output region. Remove scientific terms, component names, modality examples, claims, numbers and visible labels specific to the reference papers. Retain measured coordinates, density and styling.';
  const geometry = `Extend the same FigureForge design contract with one additional top-level key, sketch, to make the measured blueprint editable. Preserve all original keys.
"sketch":{"nodes":[{"id":"n1","parent":"panel-1","kind":"group|module|chart|matrix|icon|formula|legend","role":"short visual role","x":0,"y":0,"w":0,"h":0,"shape":"rect|rounded|ellipse","frame":"solid|dashed|none","fill":"#rrggbb","stroke":"#rrggbb","strokeWidth":2}],"connections":[{"source":"n1","target":"n2","route":"straight|elbow|curve","line":"solid|dashed","arrow":true,"color":"#rrggbb","width":2}]}
Use the same 1600x900 grid. The outer panels already have implicit ids panel-1, panel-2, etc. Do not repeat them under nodes. Place every visible shared grouping frame and inner module in sketch.nodes with a precise bounding box. List a parent group before its children; free-standing elements may omit parent. Show nested structures and the distinct fill, frame and shape used in each slot. Preserve visible branches, orthogonal routes, curved arrows and feedback links. Use actual drawn connections, including between panels and between internal modules; do not invent a single linear chain. Maximum 36 inner elements and 48 links. Do not use reference-paper names, modality-specific labels, or facts.`;
  return {system: ANALYZE_SYS + '\n' + neutral, prompt: buildAnalyzePrompt(ids.length, ids) + '\n\n' + geometry};
}
export function svgMessages(context) {
  const {ratio, content, design, referenceIds} = context;
  const {width, height} = figureCanvas(ratio);
  const system = SVG_SYS.replace('0 0 1600 900', '0 0 '+width+' '+height);
  const guide = [sketchGuide(context.projection), styleGuide(design, ratio)].filter(Boolean).join('\n');
  return {system: system + '\n' + paperGrounding, prompt: buildPrompt(content, guide, referenceIds, context)};
}
export function bitmapMessages(context) {
  const {ratio, resolution, model, content, design} = context;
  const layoutGuide = styleGuide(design, ratio);
  const tg = TARGETS[context.target] || TARGETS.overview;
  const guide = layoutGuide
    ? `INTERNAL REFERENCE GUIDE, never render its planning text or coordinates. Synthesize panel topology, density, palette, spacing, arrows and hierarchy; reflow geometry to fill the requested rectangle:\n${layoutGuide}\n\n`
    : '';
  const logicalCanvas=figureCanvas(ratio);
  const hasAnalyzedLayout=!!design;
  const projection = sketchGuide(context.projection, true);
  const zonePriority=compactImageGuide(design);
  const detailedPrompt = `Required canvas aspect ratio ${ratio}; compose on a ${logicalCanvas.width}×${logicalCanvas.height} logical layout grid. Requested output resolution ${resolution} is independent of the canvas ratio. Preserve this canvas shape and render crisp legible details.\n${zonePriority}\n${guide}`
    + `${tg.img}. Derive a fresh composition from the recurring visual grammar shared by all supplied references; no single reference is a master and no reference is privileged by upload order. `
    + `Mirror the common panel divisions, relative proportions, nesting, reading direction, spacing rhythm, palette, stroke language, arrow language and visual density, while inventing new paper-specific contents. `
    + `When the references support it, use 3-5 dense panels with thick outer containers and finer module borders, mixed solid/dashed frames, and a meaningful visual element in every slot. `
    + `Do not copy any one reference's exact composition, subject matter, text, thumbnails, icons or image pixels, and do not create a generic empty grid. `
    + `Publication-quality scientific figure for a top-tier ML paper. `
    + `Use a prominent bold TITLE line when that is a recurring convention in the references, otherwise keep a compact top region. `
    + `Use the recurring zone count, order, relative widths/heights and module-slot density from the design contract, allowing a new arrangement that combines the shared structure. `
    + `Do not collapse the shared structure into a sparse or symmetric generic grid. Treat the blueprint as a construction plan; every defined slot must receive `
    + `one concrete content module from this paper. Preserve nesting, but resize and reflow modules to fill the full rectangular composition. Headers must name actual paper components, never blueprint zone names or coordinates. `
    + `Use nested grouping where the shared blueprint shows it: section containers, grouping frames and module boxes are not interchangeable. `
    + `Inside each prescribed slot, use the module kind named by the blueprint — illustration, mini chart, table, formula, photo thumbnail, icon, `
    + `matrix, timeline or flow strip — and keep its footprint and alignment. Do not collapse several slots into one large generic card. `
    + `FILL EVERY SECTION, BUT NEVER WITH COPIES. Each section's interior should be occupied by module `
    + `boxes, not left as a large empty area; what must not happen is filling it with near-identical `
    + `blocks. Make the contents of neighbouring boxes genuinely different in kind: an icon module, a `
    + `small chart or plot, a formula, a matrix or grid, a diagram fragment, a photo thumbnail, a `
    + `flow strip, a table. `
    + `Every element must earn its place by being relevant to THIS paper: take the modules and parts of `
    + `the reference figures as your vocabulary, but fill them with the components, variables, stages `
    + `and results that the paper content below actually describes. An element that could belong to any `
    + `paper is filler; an element that shows this method's own parts is content. `
    + `Keep the boxes tightly packed within a section, with even small gaps between them so the eye `
    + `separates them; the gaps belong between boxes, not as an empty region inside a section. `
    + `USE DASHED FRAMES FOR A REASON: an optional or future stage, an iterative loop, a repeated `
    + `group, or something outside the core method. A dashed frame that means nothing is worse than `
    + `no frame. `
    + `Keep the geometry square and orderly: axis-aligned rectangles with at most a slight corner `
    + `radius, even gaps between boxes, and crisp straight arrows. `
    + `USE COLOUR TO SEPARATE GROUPS — do not paint everything one tint. `
    + `Give each panel a DIFFERENT pale background tint, so the panels read apart at a glance. `
    + `Within a panel, give the module boxes fills that differ from each other and from the panel `
    + `behind them, drawn from the palette above; do not repeat a single fill for every box. `
    + `Let a saturated accent colour mark the one or two most important blocks, and keep grouping `
    + `frames lighter or neutral so the nested levels stay readable. Aim for the same colour variety `
    + `as the reference figures, where a reader can tell the panels and the individual modules apart `
    + `by fill alone. `
    + `Draw MANY borders: not one outline per panel, but a border around every module box inside it, `
    + `plus arrows and dashed grouping frames. Vary the border style — SOLID for concrete modules, `
    + `arrows and data-flow steps, DASHED for optional, repeated, conceptual or grouped blocks — so the `
    + `levels are obvious at a glance. `
    + `Arrows show the data flow between components, and they carry much of the structure: long `
    + `connectors that span the whole figure, dashed feedback loops that route back to an earlier `
    + `stage, and short arrows inside a group. Small elements may also sit OUTSIDE the main sections `
    + `— a legend, a partner or dataset icon, a training-loop inset at the side, a result thumbnail `
    + `beside its stage — which is how real figures keep their middle from looking stuffed. `
    + `Line weight and line style carry meaning here: draw each panel's outer container border clearly `
    + `THICKER than the module boxes inside it, and vary the strokes — dashed borders for optional, `
    + `conceptual or repeated blocks, solid borders for concrete modules — so groups stay distinct. `
    + `Follow the shared section division, colour palette, box shapes, border weights `
    + `and arrow style: mirror the common topology, density and spacing rhythm while using the paper content below `
    + `to populate new semantic roles. `
    + `Use short readable English labels that name the actual paper components. Use paper-supported glyphs or `
    + `annotations where a paragraph would crowd the figure. `
    + `White background, clean flat vector illustration, crisp aligned shapes, clearly readable short `
    + `English labels. `
    + `FINAL CHECK before you finish. Read the figure as a reviewer would. `
    + `Is a corner or section still holding a large empty area? Resize and redistribute the existing paper-specific modules to fill the rectangle; do not invent results or filler. `
    + `Is any box a near-duplicate of its neighbour, or an element that could sit in any paper? `
    + `Replace it with a different kind of element that is specific to this method. `
    + `Can a reader name what every box contains by looking at it? If a box is generic, make it `
    + `concrete: name the variable, the stage, the metric or the component it stands for. `
    + `Does every dashed frame stand for something a reader could name? If not, make it solid or drop it. `
    + `Can a reader follow the flow from the arrows alone? Add a connector if a step is unclear. `
    + `Is the colour varied enough that sections and groups read apart, without turning garish? `
    + `The goal is a figure that is full, varied and specific to this paper — what a top-conference `
    + `reviewer would find clear and well judged. `;
  const budget=imagePromptBudget(model);
  // Mandatory bitmap-only rules stay outside style compression on every route.
  const compositionRules=`COMPOSITION RULES: Fill the complete ${ratio} rectangular canvas with balanced panels and small even margins/gutters. No missing corner, L-shaped content, or large blank region. Resize/reflow existing modules without inventing content. Never draw planning metadata: Zone labels/numbers, layout coordinates/percentages, role codes or instructions. Show only paper-specific labels; genuine chart axes/measurements are allowed.\n`;
  const projectionBudget=Math.floor(budget.limit*(budget.unit==='tokens'?.33:.52));
  const compact=`Preserve panel hierarchy, arrows, palette and dense meaningful modules.\n`
    +(projection?fitImagePrompt(projection,budget,projectionBudget)+'\n':zonePriority)
    +`Populate every zone with this paper's actual method and results. ${tg.img.slice(0,100)}. Short legible labels.\n`
    +(budget.unit==='chars' || !hasAnalyzedLayout
      ? fitImagePrompt(layoutGuide||'',budget,Math.floor(budget.limit*(projection?.17:.35)))+'\n'
      : '');
  // Keep the selected intent outside style compression, including custom text.
  const finishedFigure=`Create one finished, publication-quality ${ratio} scientific figure. Draw the actual method, stages and supported results from Paper content below. Render short, readable labels on the figure now. Give every substantive module a meaningful label or a recognizable paper-specific illustration. Omit unused slots and decorative filler. Use the reference-derived design for visual organization and the composition plan for layout, including intentional sketch edits.\n`;
  const intent=finishedFigure+generationIntent(context)+'\n'+compositionRules+paperGrounding+'\n'+(context.edits?context.edits+'\n':'');
  const paperReserve=Math.min(imagePromptSize(content,budget),Math.floor(budget.limit*(budget.unit==='tokens'?.25:.35)));
  const paperHeader='\nPaper content (figure-critical facts first):\n';
  if(imagePromptSize(intent+paperHeader,budget)+paperReserve>=budget.limit){
    throw new Error('FIGURE_PROMPT_TOO_LONG');
  }
  const promptBase=projection || budget.unit==='tokens' || imagePromptSize(detailedPrompt,budget)>budget.limit-paperReserve
    ? compact : detailedPrompt;
  const fittedBase=fitImagePrompt(promptBase,budget,budget.limit-paperReserve-imagePromptSize(intent+paperHeader,budget));
  const paper=prioritizedImagePaper(content,budget,budget.limit-imagePromptSize(intent+fittedBase+paperHeader,budget));
  const imgPrompt=intent+fittedBase+paperHeader+paper;

  return imgPrompt;
}
