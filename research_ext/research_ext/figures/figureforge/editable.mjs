// FigureForge ad9e7e31b43a4ba0d1fdee389f4345528d640052, extracted from forge/index.html (MIT).
// See ../UPSTREAM_LICENSE.txt.
import {parseEditablePath, expandEditableTextPaths, editableShapeFrame, geometrySegments} from "./editable-native.mjs";
import {layoutEditableText} from "./editable-text-layout.mjs";
import {recoverBitmapResponse} from "./bitmap-response.mjs";
import {extractEditableNodes} from "./reconstruction-core.mjs";
import {expandStructuredNodes} from "./reconstruction-pipeline.mjs";
import {typographyTolerance, rasterRecognitionPolicy} from "./bitmap-evidence.mjs";
import {buildNativePptx} from "./editable-native.mjs";

const EXPORT_CANVAS = {w:1600, h:900};

function svgColorToHex(value){
  if(!value) return null;
  let v = String(value).trim().toLowerCase();
  if(v==='none' || v==='transparent') return null;
  if(v==='currentcolor') return '000000';
  if(/^[0-9a-f]{3}$/.test(v)) return v.split('').map(c=>c+c).join('').toUpperCase();
  if(/^[0-9a-f]{6}$/.test(v)) return v.toUpperCase();
  if(/^[0-9a-f]{8}$/.test(v)) return v.slice(0,6).toUpperCase();
  if(/^#[0-9a-f]{3}$/.test(v)) return v.slice(1).split('').map(c=>c+c).join('').toUpperCase();
  if(/^#[0-9a-f]{6}$/.test(v)) return v.slice(1).toUpperCase();
  if(/^#[0-9a-f]{8}$/.test(v)) return v.slice(1,7).toUpperCase();   // drop alpha
  const rgb = v.match(/^rgba?\(([^)]+)\)$/);
  if(rgb){
    const parts = rgb[1].split(/[,\s/]+/).filter(Boolean).map(Number);
    if(parts.length>=3 && parts.slice(0,3).every(n=>Number.isFinite(n))){
      if(parts.length>=4 && parts[3]===0) return null;
      return parts.slice(0,3).map(n=>Math.max(0,Math.min(255,Math.round(n))).toString(16).padStart(2,'0')).join('').toUpperCase();
    }
    return null;
  }
  const named = {black:'000000',white:'FFFFFF',red:'FF0000',green:'008000',blue:'0000FF',gray:'808080',grey:'808080',silver:'C0C0C0',orange:'FFA500',yellow:'FFFF00',purple:'800080',navy:'000080',teal:'008080',brown:'A52A2A',lightgray:'D3D3D3',lightgrey:'D3D3D3',darkgray:'A9A9A9'};
  return named[v] || null;
}

function parseTransformList(value){
  const ops = [];
  const re = /([a-zA-Z]+)\s*\(([^)]*)\)/g;
  let m;
  while((m = re.exec(value||''))){
    const nums = m[2].split(/[\s,]+/).filter(s=>s!=='').map(Number);
    if(nums.some(n=>!Number.isFinite(n))) continue;
    ops.push({fn:m[1].toLowerCase(), a:nums});
  }
  return ops;
}

function multiplyMatrix(m1, m2){   // m1 * m2, both [a,b,c,d,e,f]
  return [
    m1[0]*m2[0]+m1[2]*m2[1], m1[1]*m2[0]+m1[3]*m2[1],
    m1[0]*m2[2]+m1[2]*m2[3], m1[1]*m2[2]+m1[3]*m2[3],
    m1[0]*m2[4]+m1[2]*m2[5]+m1[4], m1[1]*m2[4]+m1[3]*m2[5]+m1[5],
  ];
}

function opsToMatrix(ops){
  let m = [1,0,0,1,0,0];
  ops.forEach(function(op){
    const a = op.a;
    let next = null;
    if(op.fn==='translate') next = [1,0,0,1, a[0]||0, a[1]||0];
    else if(op.fn==='scale'){ const sx=a[0]==null?1:a[0], sy=a[1]==null?sx:a[1]; next=[sx,0,0,sy,0,0]; }
    else if(op.fn==='rotate'){
      const t = (a[0]||0)*Math.PI/180, cos=Math.cos(t), sin=Math.sin(t);
      if(a.length>=3){
        const cx=a[1], cy=a[2];
        next = multiplyMatrix(multiplyMatrix([1,0,0,1,cx,cy],[cos,sin,-sin,cos,0,0]),[1,0,0,1,-cx,-cy]);
      } else next = [cos,sin,-sin,cos,0,0];
    }
    else if(op.fn==='matrix' && a.length>=6) next = a.slice(0,6);
    else if(op.fn==='skewx') next = [1,0,Math.tan((a[0]||0)*Math.PI/180),1,0,0];
    else if(op.fn==='skewy') next = [1,Math.tan((a[0]||0)*Math.PI/180),0,1,0,0];
    if(next) m = multiplyMatrix(m, next);
  });
  return m;
}

function styleOf(el){
  let s = {};
  try{ s = el.style || {}; }catch(_){ s = {}; }
  let computed = null;
  try{ computed = window.getComputedStyle(el); }catch(_){ /* detached SVG */ }
  const pick = name => {
    const inline = s && s.getPropertyValue && s.getPropertyValue(name);
    if(inline) return inline;
    const resolved = computed && computed.getPropertyValue(name);
    if(resolved) return resolved;
    const attr = el.getAttribute(name);
    return attr || null;
  };
  return {
    fill: pick('fill'),
    stroke: pick('stroke'),
    strokeWidth: pick('stroke-width'),
    opacity: pick('opacity'),
    fillOpacity: pick('fill-opacity'),
    strokeOpacity: pick('stroke-opacity'),
    fontFamily: pick('font-family'),
    fontSize: pick('font-size'),
    fontWeight: pick('font-weight'),
    fontStyle: pick('font-style'),
    textAnchor: pick('text-anchor'),
    dominantBaseline: pick('dominant-baseline'),
    strokeDasharray: pick('stroke-dasharray'),
    markerEnd: pick('marker-end'),
  };
}

function parseSvgScene(svg){
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
  if(doc.querySelector('parsererror')) throw new Error('scene: SVG could not be parsed');
  const root = doc.documentElement;
  const vbRaw = (root.getAttribute('viewBox')||'').trim().split(/[\s,]+/).map(Number);
  const vb = (vbRaw.length===4 && vbRaw.every(Number.isFinite) && vbRaw[2]>0 && vbRaw[3]>0)
    ? vbRaw
    : [0,0, parseFloat(root.getAttribute('width'))||EXPORT_CANVAS.w, parseFloat(root.getAttribute('height'))||EXPORT_CANVAS.h];

  // A hidden host gives getBBox exact text metrics for the real font and size.
  const host = document.createElement('div');
  host.setAttribute('aria-hidden','true');
  host.style.cssText = 'position:fixed;left:-100000px;top:0;width:'+vb[2]+'px;height:'+vb[3]+'px;overflow:hidden;pointer-events:none;';
  const live = document.importNode(root, true);
  live.setAttribute('width', vb[2]); live.setAttribute('height', vb[3]);
  host.appendChild(live);
  document.body.appendChild(host);

  const nodes = [];
  const warnings = [];

  function applyMatrix(m, x, y){
    return { x: m[0]*x + m[2]*y + m[4], y: m[1]*x + m[3]*y + m[5] };
  }
  const dashOf = st => !!st.strokeDasharray && st.strokeDasharray !== 'none' && st.strokeDasharray !== '0';
  const arrowOf = st => !!st.markerEnd && st.markerEnd !== 'none';
  const numberPair = p => `${+p.x.toFixed(5)} ${+p.y.toFixed(5)}`;
  function transformedPath(d, m){
    return parseEditablePath(d).map(path=>{
      let result = 'M '+numberPair(applyMatrix(m,path.start.x,path.start.y));
      path.commands.forEach(command=>{
        if(command.type==='cubic'){
          result += ' C '+numberPair(applyMatrix(m,command.c1.x,command.c1.y))+
            ' '+numberPair(applyMatrix(m,command.c2.x,command.c2.y))+
            ' '+numberPair(applyMatrix(m,command.end.x,command.end.y));
        } else result += ' L '+numberPair(applyMatrix(m,command.end.x,command.end.y));
      });
      return result+(path.closed?' Z':'');
    }).join(' ');
  }
  function transformedPoints(raw, m){
    const values=String(raw||'').match(/[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:e[-+]?\d+)?/gi)||[];
    const points=[];
    for(let i=0;i+1<values.length;i+=2) points.push(numberPair(applyMatrix(m,Number(values[i]),Number(values[i+1]))));
    return points.join(' ');
  }

  function walk(el, matrix, useStack=new Set()){
    const tag = (el.tagName||'').toLowerCase();
    const own = parseTransformList(el.getAttribute('transform'));
    const m = own.length ? multiplyMatrix(matrix, opsToMatrix(own)) : matrix;
    const st = styleOf(el);

    if(tag==='defs' || tag==='style' || tag==='title' || tag==='desc' || tag==='metadata') return;
    if(tag==='use'){
      const href=el.getAttribute('href')||el.getAttribute('xlink:href')||el.getAttributeNS('http://www.w3.org/1999/xlink','href')||'';
      const match=href.match(/^#([^\s]+)$/);
      if(!match){warnings.push('external or missing <use> reference was skipped');return;}
      let refId; try{refId=decodeURIComponent(match[1]);}catch(_){refId=match[1];}
      if(useStack.has(refId)){warnings.push('cyclic <use> reference was skipped: '+refId);return;}
      const target=[...live.querySelectorAll('[id]')].find(node=>node.id===refId);
      if(!target){warnings.push('unresolved <use> reference was skipped: '+refId);return;}
      const num=(name,fallback)=>{const v=parseFloat(el.getAttribute(name));return Number.isFinite(v)?v:fallback;};
      let instanceMatrix=multiplyMatrix(m,[1,0,0,1,num('x',0),num('y',0)]);
      const nextStack=new Set(useStack);nextStack.add(refId);
      const instance=document.createElementNS('http://www.w3.org/2000/svg','g');
      ['color','fill','stroke','stroke-width','opacity','fill-opacity','stroke-opacity','font-family','font-size','font-weight','font-style','text-anchor','dominant-baseline'].forEach(name=>{const value=el.getAttribute(name);if(value!=null)instance.setAttribute(name,value);});
      if(el.getAttribute('style'))instance.setAttribute('style',el.getAttribute('style'));
      const clone=target.cloneNode(true);instance.appendChild(clone);live.appendChild(instance);
      try{
        const targetTag=(target.tagName||'').toLowerCase();
        if(targetTag==='symbol'||targetTag==='svg'){
          const view=(target.getAttribute('viewBox')||'').trim().split(/[\s,]+/).map(Number);
          const width=num('width',view.length===4?view[2]:0),height=num('height',view.length===4?view[3]:0);
          if(view.length===4&&view.every(Number.isFinite)&&view[2]>0&&view[3]>0&&width>0&&height>0){
            const par=(target.getAttribute('preserveAspectRatio')||'xMidYMid meet').trim().split(/\s+/),mode=par[0]==='defer'?par[1]:par[0];
            let sx=width/view[2],sy=height/view[3],ox=0,oy=0;
            if(mode!=='none'){const scale=(par.includes('slice')?Math.max:Math.min)(sx,sy);sx=sy=scale;const align=mode||'xMidYMid';ox=align.includes('xMax')?width-view[2]*sx:align.includes('xMid')?(width-view[2]*sx)/2:0;oy=align.includes('YMax')?height-view[3]*sy:align.includes('YMid')?(height-view[3]*sy)/2:0;}
            instanceMatrix=multiplyMatrix(instanceMatrix,[sx,0,0,sy,ox-view[0]*sx,oy-view[1]*sy]);
          }else if(targetTag==='symbol')warnings.push('symbol without a valid viewBox was skipped: '+refId);
        }
        if(targetTag==='symbol'||targetTag==='svg')[...clone.children].forEach(child=>walk(child,instanceMatrix,nextStack));else walk(clone,instanceMatrix,nextStack);
      }finally{instance.remove();}
      return;
    }

    if(tag==='g' || tag==='svg'){
      [...el.children].forEach(child=>walk(child, m));
      return;
    }

    const num = (name, fallback) => {
      const raw = el.getAttribute(name);
      if(raw==null) return fallback;
      const v = parseFloat(raw);
      return Number.isFinite(v) ? v : fallback;
    };

    if(tag==='rect'){
      const x=num('x',0), y=num('y',0), w=num('width',0), h=num('height',0);
      if(w<=0 || h<=0) return;
      const corners = [applyMatrix(m,x,y), applyMatrix(m,x+w,y), applyMatrix(m,x,y+h)];
      const x0=Math.min(corners[0].x,corners[1].x,corners[2].x), y0=Math.min(corners[0].y,corners[1].y,corners[2].y);
      const x1=Math.max(corners[0].x,corners[1].x,corners[2].x), y1=Math.max(corners[0].y,corners[1].y,corners[2].y);
      const rot = Math.atan2(m[1], m[0]) * 180/Math.PI;
      const rx = (num('rx',0) || num('ry',0)) || 0;
      nodes.push({type:'rect', x:x0, y:y0, w:x1-x0, h:y1-y0, radius:rx,
        fill:svgColorToHex(st.fill), stroke:svgColorToHex(st.stroke),
        strokeWidth:parseFloat(st.strokeWidth)||0, dash:dashOf(st), rotate:Math.abs(rot)>0.01?rot:0});
      return;
    }

    if(tag==='circle' || tag==='ellipse'){
      const cx=num('cx',0), cy=num('cy',0);
      const rx = tag==='circle' ? num('r',0) : num('rx',0);
      const ry = tag==='circle' ? num('r',0) : num('ry',0);
      if(rx<=0 || ry<=0) return;
      const c = applyMatrix(m, cx, cy);
      const scaleX = Math.hypot(m[0], m[1]) || 1;
      const scaleY = Math.hypot(m[2], m[3]) || 1;
      nodes.push({type:'ellipse', x:c.x-rx*scaleX, y:c.y-ry*scaleY, w:rx*2*scaleX, h:ry*2*scaleY,
        fill:svgColorToHex(st.fill), stroke:svgColorToHex(st.stroke),
        strokeWidth:parseFloat(st.strokeWidth)||0, dash:dashOf(st)});
      return;
    }

    if(tag==='line'){
      const p1 = applyMatrix(m, num('x1',0), num('y1',0));
      const p2 = applyMatrix(m, num('x2',0), num('y2',0));
      nodes.push({type:'line', x:p1.x, y:p1.y, x2:p2.x, y2:p2.y,
        stroke:svgColorToHex(st.stroke), strokeWidth:parseFloat(st.strokeWidth)||1,
        dash:dashOf(st), arrow:arrowOf(st)});
      return;
    }

    if(tag==='polygon' || tag==='polyline' || tag==='path'){
      const d = el.getAttribute('d');
      const pts = el.getAttribute('points');
      let bbox = null;
      try{ bbox = el.getBBox(); }catch(_){ bbox = null; }
      if(bbox && (bbox.width>0 || bbox.height>0)){
        const corners = [applyMatrix(m,bbox.x,bbox.y), applyMatrix(m,bbox.x+bbox.width,bbox.y),
                         applyMatrix(m,bbox.x,bbox.y+bbox.height), applyMatrix(m,bbox.x+bbox.width,bbox.y+bbox.height)];
        const xs=corners.map(c=>c.x), ys=corners.map(c=>c.y);
        const parsed=tag==='path'?parseEditablePath(d):null;
        if(tag==='path' && parsed.length===1 && !parsed[0].closed && parsed[0].commands.length===1 && parsed[0].commands[0].type==='line'){
          const p1=applyMatrix(m,parsed[0].start.x,parsed[0].start.y);
          const p2=applyMatrix(m,parsed[0].commands[0].end.x,parsed[0].commands[0].end.y);
          nodes.push({type:'line',x:p1.x,y:p1.y,x2:p2.x,y2:p2.y,
            stroke:svgColorToHex(st.stroke),strokeWidth:parseFloat(st.strokeWidth)||1,
            dash:dashOf(st),arrow:arrowOf(st)});
          return;
        }
        nodes.push({type:tag==='path'?'path':'polyline',
          x:Math.min(...xs), y:Math.min(...ys),
          w:Math.max(...xs)-Math.min(...xs), h:Math.max(...ys)-Math.min(...ys),
          d:tag==='path'?transformedPath(d,m):null,
          points:tag==='path'?null:transformedPoints(pts,m),
          fill:svgColorToHex(st.fill), stroke:svgColorToHex(st.stroke),
          strokeWidth:parseFloat(st.strokeWidth)||1,
          dash:dashOf(st), arrow:arrowOf(st),
          closed: tag==='polygon'});
      } else warnings.push(tag+' element without measurable bounds was skipped');
      return;
    }

    if(tag==='image'){
      const href = el.getAttribute('href') || el.getAttribute('xlink:href') || '';
      const x=num('x',0), y=num('y',0), w=num('width',0), h=num('height',0);
      if(!href) return;
      const iw=w||vb[2], ih=h||vb[3];
      const corners=[applyMatrix(m,x,y),applyMatrix(m,x+iw,y),applyMatrix(m,x,y+ih),applyMatrix(m,x+iw,y+ih)];
      const xs=corners.map(p=>p.x), ys=corners.map(p=>p.y);
      if(Math.abs(m[1])>1e-6 || Math.abs(m[2])>1e-6)
        warnings.push('rotated or skewed image uses its transformed bounds');
      nodes.push({type:'image', x:Math.min(...xs), y:Math.min(...ys),
        w:Math.max(...xs)-Math.min(...xs), h:Math.max(...ys)-Math.min(...ys), href});
      return;
    }

    if(tag==='text'){
      // tspan children with their own x/y are separate lines; otherwise the whole
      // string is one label and the parent's position is authoritative.
      const kids = [...el.children].filter(c=>(c.tagName||'').toLowerCase()==='tspan');
      const positioned = kids.filter(k=>k.getAttribute('x')!=null || k.getAttribute('y')!=null);
      if(positioned.length && positioned.length===kids.length && kids.length>1){
        kids.forEach(k=>emitText(k, m, st, el));
        return;
      }
      emitText(el, m, st, el);
      return;
    }

    // Unknown element types: recurse so nothing nested is lost.
    if(el.children && el.children.length) [...el.children].forEach(child=>walk(child, m));
  }

  function emitText(el, matrix, inherited, styleSource){
    const text = (el.textContent||'').replace(/\s+/g,' ').trim();
    if(!text) return;
    const st = Object.assign({}, inherited, styleOf(el));
    const base = styleSource || el;
    const xRaw = el.getAttribute('x')!=null ? parseFloat(el.getAttribute('x')) : parseFloat(base.getAttribute('x'));
    const yRaw = el.getAttribute('y')!=null ? parseFloat(el.getAttribute('y')) : parseFloat(base.getAttribute('y'));
    const x = Number.isFinite(xRaw) ? xRaw : 0;
    const y = Number.isFinite(yRaw) ? yRaw : 0;
    let fontSize = parseFloat(st.fontSize);
    if(!Number.isFinite(fontSize) || fontSize<=0) fontSize = 16;

    let box = null;
    try{ box = el.getBBox(); }catch(_){ box = null; }
    const anchor = (st.textAnchor||'start').toLowerCase();
    // getBBox includes text-anchor and the real ascender. SVG x/y is a
    // baseline point, while every editable exporter expects a box top-left.
    const fallbackWidth = text.length*fontSize*0.58;
    const sourceBox = box && box.width>0 && box.height>0 ? box : {
      x:x-(anchor==='middle'?fallbackWidth/2:anchor==='end'?fallbackWidth:0),
      y:y-fontSize*0.8, width:fallbackWidth, height:fontSize*1.25,
    };
    const center = applyMatrix(matrix, sourceBox.x+sourceBox.width/2, sourceBox.y+sourceBox.height/2);
    const scaleX = Math.hypot(matrix[0],matrix[1]) || 1;
    const scaleY = Math.hypot(matrix[2],matrix[3]) || 1;
    const width = sourceBox.width*scaleX, height = sourceBox.height*scaleY;
    const rotation = Math.atan2(matrix[1],matrix[0])*180/Math.PI;
    if(Math.abs(matrix[0]*matrix[2]+matrix[1]*matrix[3])>1e-5)
      warnings.push('skewed text was approximated by a rotated editable text box');

    nodes.push({
      type:'text', text,
      x:center.x-width/2, y:center.y-height/2, w:width, h:height,
      fontSize: fontSize*scaleY,
      anchor:'start', svgAnchor:anchor,
      baselineRatio: (y-sourceBox.y)/Math.max(sourceBox.height,1),
      rotation: Math.abs(rotation)>0.01?rotation:0,
      fill: svgColorToHex(st.fill) || '000000',
      fontFamily: st.fontFamily || null,
      bold: String(st.fontWeight||'').match(/^(bold|[6-9]00)$/) ? true : false,
      italic: String(st.fontStyle||'')==='italic',
      role: el.getAttribute('data-role') || null,
    });
  }

  try{
    walk(live, [1,0,0,1,0,0]);
  } finally {
    if(host.parentNode) host.parentNode.removeChild(host);
  }

  return {
    schema:'figureforge.scene.v2',
    canvas:{x:vb[0], y:vb[1], width:vb[2], height:vb[3], viewBox:vb.join(' ')},
    nodes,
    counts:{total:nodes.length, text:nodes.filter(n=>n.type==='text').length,
            shapes:nodes.filter(n=>n.type!=='text'&&n.type!=='image').length,
            images:nodes.filter(n=>n.type==='image').length},
    warnings,
  };
}

function escapeSvgAttr(value){
  return String(value).replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[ch]));
}

function xmlEscape(value){
  return String(value==null?'':value).replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[ch]));
}

function exportColor(value, fallback){
  const s=String(value==null?'':value).trim();
  if(!s || s==='none' || s==='transparent') return fallback || 'none';
  return s.replace(/^#/,'');
}

function drawioColor(value, fallback){
  const c=exportColor(value,fallback);
  return c==='none' ? 'none' : '#'+c;
}

function encodeDrawioStencil(stencil){
  // draw.io's Graph.decompress expects URI-encoded XML in a raw DEFLATE
  // stream. Stored DEFLATE blocks keep this dependency-free in the browser.
  const source=new TextEncoder().encode(encodeURIComponent(stencil));
  const blocks=[];
  for(let offset=0;offset<source.length;){
    const count=Math.min(65535,source.length-offset);
    const block=new Uint8Array(5+count);
    block[0]=offset+count===source.length?1:0;
    block[1]=count&255; block[2]=count>>8;
    block[3]=~count&255; block[4]=(~count>>8)&255;
    block.set(source.subarray(offset,offset+count),5);
    blocks.push(block);
    offset+=count;
  }
  let binary='';
  for(const block of blocks){
    for(let offset=0;offset<block.length;offset+=8192)
      binary+=String.fromCharCode(...block.subarray(offset,offset+8192));
  }
  return btoa(binary);
}

function sceneToDrawio(scene){
  scene=expandEditableTextPaths(scene);
  const rawCanvas = scene.canvas || {};
  const c = Object.assign({}, rawCanvas, {
    width: Number(rawCanvas.width || rawCanvas.w || EXPORT_CANVAS.w),
    height: Number(rawCanvas.height || rawCanvas.h || EXPORT_CANVAS.h),
  });
  const cells = [];
  let seq = 10;
  const nextId = ()=> 'ff' + (seq++);
  const xml = s => xmlEscape(s);

  scene.nodes.forEach(function(n){
    if(n.export===false) return;
    const id = nextId();
    if(n.type==='text'){
      const anchor = n.anchor==='middle' ? 'center' : (n.anchor==='end' ? 'right' : 'left');
      const font = scene.svgSource ? n.fontSize||16 : layoutEditableText(n.text,n).fontSize;
      const family = String(n.fontFamily||'Arial').split(',')[0].replace(/["';]/g,'').trim();
      const face = ({'serif':'Times New Roman','sans-serif':'Arial','monospace':'Courier New'})[family.toLowerCase()]||family||'Arial';
      const weight = (n.bold?1:0)+(n.italic?2:0);
      const style = 'text;html=1;strokeColor=none;fillColor=none;align='+anchor+';verticalAlign=top;spacing=0;'+
                    'fontSize='+Math.round(font)+';fontColor='+drawioColor(n.fill,'000000')+';fontFamily='+face+
                    (weight?';fontStyle='+weight:'')+
                    (Number.isFinite(Number(n.rotation))?';rotation='+Number(n.rotation).toFixed(3):'')+';whiteSpace=nowrap;';
      const w = Math.max(n.w, 8), h = Math.max(n.h, font*1.2, 8);
      const x = n.x-(w-n.w)*(anchor==='center'?.5:anchor==='right'?1:0);
      cells.push('<mxCell id="'+id+'" value="'+xml(n.text)+'" style="'+xml(style)+'" vertex="1" parent="1">'+
                 '<mxGeometry x="'+Math.round(x)+'" y="'+Math.round(n.y)+'" width="'+Math.round(w)+'" height="'+Math.round(h)+'" as="geometry"/></mxCell>');
      return;
    }
    if(n.type==='line'){
      const style = 'endArrow='+(n.arrow?'classic':'none')+';html=1;strokeColor='+drawioColor(n.stroke,scene.svgSource?'none':'000000')+';strokeWidth='+(n.strokeWidth||1)+';'+(n.dash?'dashed=1;':'');
      cells.push('<mxCell id="'+id+'" style="'+style+'" edge="1" parent="1">'+
                 '<mxGeometry relative="1" as="geometry"><mxPoint x="'+Math.round(n.x)+'" y="'+Math.round(n.y)+'" as="sourcePoint"/>'+
                 '<mxPoint x="'+Math.round(n.x2)+'" y="'+Math.round(n.y2)+'" as="targetPoint"/></mxGeometry></mxCell>');
      return;
    }
    if(n.type==='ellipse'){
      const style = 'ellipse;whiteSpace=wrap;html=1;fillColor='+drawioColor(n.fill,'none')+';strokeColor='+drawioColor(n.stroke,scene.svgSource?'none':'000000')+';strokeWidth='+(n.strokeWidth||1)+';'+(n.dash?'dashed=1;':'');
      cells.push('<mxCell id="'+id+'" style="'+style+'" vertex="1" parent="1">'+
                 '<mxGeometry x="'+Math.round(n.x)+'" y="'+Math.round(n.y)+'" width="'+Math.round(n.w)+'" height="'+Math.round(n.h)+'" as="geometry"/></mxCell>');
      return;
    }
    if(n.type==='rect'){
      // mxRectangleShape uses arcSize / 2 as the radius in absolute mode.
      // Preserve measured small/fractional corners instead of imposing a percentage floor.
      const radius=Math.max(0,Math.min(Number(n.radius)||0,n.w/2,n.h/2));
      const rounded = radius>0 ? 'rounded=1;absoluteArcSize=1;arcSize='+(radius*2)+';' : 'rounded=0;';
      const style = rounded+'whiteSpace=wrap;html=1;fillColor='+drawioColor(n.fill,'none')+';strokeColor='+drawioColor(n.stroke,'none')+';strokeWidth='+(n.strokeWidth||1)+';'+(n.dash?'dashed=1;':'');
      cells.push('<mxCell id="'+id+'" style="'+style+'" vertex="1" parent="1">'+
                 '<mxGeometry x="'+n.x+'" y="'+n.y+'" width="'+n.w+'" height="'+n.h+'" as="geometry"/></mxCell>');
      return;
    }
    if(n.type==='path' || n.type==='polyline'){
      const segments=geometrySegments(n), points=segments.flatMap(s=>s.points);
      if(!points.length) return;
      const minX=Math.min(...points.map(p=>p.x)), minY=Math.min(...points.map(p=>p.y));
      const maxX=Math.max(...points.map(p=>p.x)), maxY=Math.max(...points.map(p=>p.y));
      const bw=Math.max(1,maxX-minX), bh=Math.max(1,maxY-minY);
      const pathXml=segments.map(s=>'<path><move x="'+((s.points[0].x-minX)/bw*100).toFixed(4)+'" y="'+((s.points[0].y-minY)/bh*100).toFixed(4)+'"/>'+s.points.slice(1).map(p=>'<line x="'+((p.x-minX)/bw*100).toFixed(4)+'" y="'+((p.y-minY)/bh*100).toFixed(4)+'"/>').join('')+(s.closed?'<close/>':'')+'</path>'+(s.closed&&n.fill&&n.fill!=='none'?'<fillstroke/>':'<stroke/>')).join('');
      const stencil='<shape name="FigureForge Path" w="100" h="100" aspect="variable" strokewidth="inherit"><foreground>'+pathXml+'</foreground></shape>';
      const style = 'shape=stencil('+encodeDrawioStencil(stencil)+');whiteSpace=wrap;html=1;fillColor='+drawioColor(n.fill,'none')+';strokeColor='+drawioColor(n.stroke,scene.svgSource?'none':'000000')+';strokeWidth='+(n.strokeWidth||1)+';'+(n.dash?'dashed=1;':'');
      cells.push('<mxCell id="'+id+'" value="" style="'+style+'" vertex="1" parent="1">'+
                 '<mxGeometry x="'+minX.toFixed(3)+'" y="'+minY.toFixed(3)+'" width="'+bw.toFixed(3)+'" height="'+bh.toFixed(3)+'" as="geometry"/></mxCell>');
      return;
    }
    if(n.type==='image'){
      const style = 'shape=image;imageAspect=0;aspect=fixed;image='+xmlEscape(n.href||'')+';';
      cells.push('<mxCell id="'+id+'" style="'+style+'" vertex="1" parent="1">'+
                 '<mxGeometry x="'+Math.round(n.x)+'" y="'+Math.round(n.y)+'" width="'+Math.round(n.w)+'" height="'+Math.round(n.h)+'" as="geometry"/></mxCell>');
      return;
    }
  });

  return '<?xml version="1.0" encoding="UTF-8"?>\n'+
    '<mxfile host="app.diagrams.net" agent="FigureForge" type="device">'+
    '<diagram id="figureforge" name="FigureForge">'+
    '<mxGraphModel dx="1600" dy="900" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="'+c.width+'" pageHeight="'+c.height+'" math="0" shadow="0">'+
    '<root><mxCell id="0"/><mxCell id="1" parent="0"/>'+cells.join('')+'</root>'+
    '</mxGraphModel></diagram></mxfile>';
}

function sceneToVsdxFiles(scene, font){
  scene=expandEditableTextPaths(scene);
  const imageNodes = (scene && Array.isArray(scene.nodes)) ? scene.nodes.filter(n=>n && n.type==='image') : [];
  const canvasAudit = (scene && scene.canvas) || {};
  const canvasAreaAudit = Math.max(1, Number(canvasAudit.width||canvasAudit.w||EXPORT_CANVAS.w) * Number(canvasAudit.height||canvasAudit.h||EXPORT_CANVAS.h));
  if(imageNodes.some(n=>!/^data:image\//i.test(String(n.href||'')))) throw new Error('VSDX export requires cropped image parts; reconstruct again');
  if(imageNodes.some(n=>Number(n.w||0)*Number(n.h||0) > canvasAreaAudit*0.55)) throw new Error('VSDX export blocked: reconstruction still contains a dominant full-canvas bitmap');
  const rawCanvas = scene.canvas || {};
  const c = Object.assign({}, rawCanvas, {
    width: Number(rawCanvas.width || rawCanvas.w || EXPORT_CANVAS.w),
    height: Number(rawCanvas.height || rawCanvas.h || EXPORT_CANVAS.h),
  });
  const PX_PER_IN = c.width/10;                    // keep the same 10in width as PPTX
  const inches = v => (v/PX_PER_IN);
  const shapes = [];
  const media = [];                                // {name, bytes, contentType, ext}
  const mediaRels = [];                            // relationship entries for page1
  let mediaSeq = 0;

  function geometrySection(points, closed, filled){
    const rows = points.map((p,i)=>'<Row T="'+(i?'RelLineTo':'RelMoveTo')+'" IX="'+(i+1)+'"><Cell N="X" V="'+p[0].toFixed(6)+'"/><Cell N="Y" V="'+p[1].toFixed(6)+'"/></Row>');
    if(closed) rows.push('<Row T="RelLineTo" IX="'+(points.length+1)+'"><Cell N="X" V="'+points[0][0].toFixed(6)+'"/><Cell N="Y" V="'+points[0][1].toFixed(6)+'"/></Row>');
    return '<Section N="Geometry" IX="0"><Cell N="NoFill" V="'+(filled?0:1)+'"/><Cell N="NoLine" V="0"/>'+rows.join('')+'</Section>';
  }

  function boxGeometry(type, radius, w, h){
    if(type==='ellipse') return geometrySection(Array.from({length:48},(_,i)=>{
      const a=2*Math.PI*i/48; return [0.5+0.5*Math.cos(a),0.5+0.5*Math.sin(a)];
    }), true, true);
    const r=Math.max(0,Math.min(Number(radius)||0,w/2,h/2));
    if(!r) return geometrySection([[0,0],[1,0],[1,1],[0,1]],true,true);
    const rx=r/w, ry=r/h, points=[];
    for(const [cx,cy,a0] of [[1-rx,ry,-Math.PI/2],[1-rx,1-ry,0],[rx,1-ry,Math.PI/2],[rx,ry,Math.PI]]){
      for(let j=0;j<=6;j++){
        const a=a0+j*Math.PI/12; points.push([cx+rx*Math.cos(a),cy+ry*Math.sin(a)]);
      }
    }
    return geometrySection(points,true,true);
  }

  function dataUriParts(uri){
    const m = /^data:(image\/(png|jpeg|jpg|gif|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(String(uri||'').trim());
    if(!m) return null;
    const mime = m[1].toLowerCase();
    const ext = mime === 'image/jpeg' || mime === 'image/jpg' ? 'jpeg' : mime.split('/')[1];
    let bin;
    try{ bin = atob(m[3].replace(/\s+/g,'')); }
    catch(_){ return null; }
    const bytes = new Uint8Array(bin.length);
    for(let i=0;i<bin.length;i++) bytes[i] = bin.charCodeAt(i);
    return { bytes, contentType:mime, ext };
  }

  /* Visio stores a bitmap shape as Type="Foreign" with a rectangle geometry, the
     Img* cells, and a <ForeignData> that points at a media part through a page
     relationship. This mirrors the structure Visio itself writes. */
  function imageShape(n, ID, parts, relId){
    const w = Math.max(n.w, 1), h = Math.max(n.h, 1);
    const iw = inches(w), ih = inches(h);
    return '<Shape ID="'+ID+'" Type="Foreign" LineStyle="0" FillStyle="0" TextStyle="0">'+
      '<Cell N="PinX" V="'+inches(n.x + w/2).toFixed(4)+'"/>'+
      '<Cell N="PinY" V="'+inches(c.height - (n.y + h/2)).toFixed(4)+'"/>'+
      '<Cell N="Width" V="'+iw.toFixed(4)+'" U="IN"/><Cell N="Height" V="'+ih.toFixed(4)+'" U="IN"/>'+
      '<Cell N="LocPinX" V="'+(iw/2).toFixed(4)+'" U="IN" F="Width*0.5"/>'+
      '<Cell N="LocPinY" V="'+(ih/2).toFixed(4)+'" U="IN" F="Height*0.5"/>'+
      '<Cell N="Angle" V="0"/><Cell N="FlipX" V="0"/><Cell N="FlipY" V="0"/><Cell N="ResizeMode" V="0"/>'+
      '<Cell N="LinePattern" V="0"/><Cell N="LineWeight" V="0"/><Cell N="FillPattern" V="0"/>'+
      '<Cell N="ImgOffsetX" V="0" U="IN" F="ImgWidth*0"/><Cell N="ImgOffsetY" V="0" U="IN" F="ImgHeight*0"/>'+
      '<Cell N="ImgWidth" V="'+iw.toFixed(4)+'" U="IN" F="Width*1"/>'+
      '<Cell N="ImgHeight" V="'+ih.toFixed(4)+'" U="IN" F="Height*1"/>'+
      '<Cell N="ClippingPath" V="" F="&quot;&quot;" E="#N/A"/>'+
      '<Cell N="TxtPinX" V="'+(iw/2).toFixed(4)+'" U="IN" F="Width*0.5"/>'+
      '<Cell N="TxtPinY" V="0" U="IN" F="Height*0"/>'+
      '<Cell N="TxtWidth" V="'+iw.toFixed(4)+'" U="IN" F="Width*1"/>'+
      '<Cell N="TxtHeight" V="0" U="IN" F="Height*0"/>'+
      '<Cell N="TxtLocPinX" V="'+(iw/2).toFixed(4)+'" U="IN" F="TxtWidth*0.5"/>'+
      '<Cell N="TxtLocPinY" V="0" U="IN" F="TxtHeight*0.5"/>'+
      '<Cell N="TxtAngle" V="0"/><Cell N="VerticalAlign" V="0"/><Cell N="ShdwPattern" V="0"/>'+
      '<Section N="Geometry" IX="0">'+
        '<Cell N="NoFill" V="0"/><Cell N="NoLine" V="1"/><Cell N="NoShow" V="0"/>'+
        '<Cell N="NoSnap" V="0"/><Cell N="NoQuickDrag" V="0"/>'+
        '<Row T="RelMoveTo" IX="1"><Cell N="X" V="0"/><Cell N="Y" V="0"/></Row>'+
        '<Row T="RelLineTo" IX="2"><Cell N="X" V="1"/><Cell N="Y" V="0"/></Row>'+
        '<Row T="RelLineTo" IX="3"><Cell N="X" V="1"/><Cell N="Y" V="1"/></Row>'+
        '<Row T="RelLineTo" IX="4"><Cell N="X" V="0"/><Cell N="Y" V="1"/></Row>'+
        '<Row T="RelLineTo" IX="5"><Cell N="X" V="0"/><Cell N="Y" V="0"/></Row>'+
      '</Section>'+
      '<ForeignData ForeignType="Bitmap" CompressionType="'+parts.ext.toUpperCase()+'"><Rel r:id="'+relId+'"/></ForeignData>'+
      '</Shape>';
  }

  scene.nodes.forEach(function(n, idx){
    if(n.export === false) return;
    const ID = idx+1;
    const st = { fill:(n.fill||'none'), line:(n.stroke||'none'), weight:(n.strokeWidth||0), dash:!!(n.dash) };
    let xml = '';
    if(n.type==='image'){
      const parts = dataUriParts(n.href);
      if(parts){
        mediaSeq++;
        const name = 'image' + mediaSeq + '.' + parts.ext;
        const relId = 'rIdImg' + mediaSeq;
        media.push({ name:'visio/media/'+name, bytes:parts.bytes });
        mediaRels.push({ id:relId, target:'../media/'+name });
        xml = imageShape(n, ID, parts, relId);
      } else {
        // A reference we cannot inline (a remote URL or a path the page cannot read):
        // keep the rectangle correct instead of pretending an image is there.
        xml = '<Shape ID="'+ID+'" Type="Shape" LineStyle="0" FillStyle="0" TextStyle="0">'+
              '<Cell N="PinX" V="'+inches(n.x+n.w/2).toFixed(4)+'"/><Cell N="PinY" V="'+inches(c.height-(n.y+n.h/2)).toFixed(4)+'"/>'+
              '<Cell N="Width" V="'+inches(Math.max(n.w,4)).toFixed(4)+'"/><Cell N="Height" V="'+inches(Math.max(n.h,4)).toFixed(4)+'"/>'+
              '<Cell N="FillForegnd" V="#F3F4F6"/><Cell N="FillPattern" V="1"/>'+
              '<Cell N="LineColor" V="#9CA3AF"/><Cell N="LinePattern" V="2"/><Cell N="LineWeight" V="0.5"/>'+
              '<Cell N="ShapeType" V="Rectangle"/></Shape>';
      }
    } else if(n.type==='rect' || n.type==='ellipse'){
      const master = n.type==='ellipse' ? 'Ellipse' : 'Rectangle';
      xml = '<Shape ID="'+ID+'" Type="Shape" LineStyle="0" FillStyle="0" TextStyle="0">'+
            '<Cell N="PinX" V="'+inches(n.x+n.w/2).toFixed(4)+'"/><Cell N="PinY" V="'+inches(c.height-(n.y+n.h/2)).toFixed(4)+'"/>'+
            '<Cell N="Width" V="'+inches(Math.max(n.w,1)).toFixed(4)+'"/><Cell N="Height" V="'+inches(Math.max(n.h,1)).toFixed(4)+'"/>'+
            '<Cell N="LocPinX" V="'+inches(Math.max(n.w,1)/2).toFixed(4)+'"/><Cell N="LocPinY" V="'+inches(Math.max(n.h,1)/2).toFixed(4)+'"/>'+
            fillCells(st)+
            // The geometry already contains the measured corners; do not round it twice.
            '<Cell N="Rounding" V="0"/>'+
            '<Cell N="ShapeType" V="'+master+'"/>'+boxGeometry(n.type,n.radius,n.w,n.h)+
            '</Shape>';
    } else if(n.type==='line'){
      const x1=n.x, y1=n.y, x2=n.x2, y2=n.y2;
      const len = Math.hypot(x2-x1, y2-y1);
      // Visio ShapeSheet Angle values are radians, including when serialized
      // without an explicit unit. Degrees rotate lines to the wrong positions.
      const ang = Math.atan2(-(y2-y1), x2-x1);
      xml = '<Shape ID="'+ID+'" Type="Shape" LineStyle="0" FillStyle="0" TextStyle="0">'+
            '<Cell N="PinX" V="'+inches((x1+x2)/2).toFixed(4)+'"/><Cell N="PinY" V="'+inches(c.height-(y1+y2)/2).toFixed(4)+'"/>'+
            '<Cell N="Width" V="'+inches(Math.max(len,0.5)).toFixed(4)+'"/><Cell N="Height" V="0"/>'+
            '<Cell N="LocPinX" V="'+inches(Math.max(len,0.5)/2).toFixed(4)+'"/><Cell N="LocPinY" V="0"/>'+
            '<Cell N="Angle" V="'+ang.toFixed(4)+'"/>'+
            '<Cell N="EndArrow" V="'+(n.arrow?4:0)+'"/>'+
            '<Cell N="LineColor" V="#'+exportColor(n.stroke,'000000')+'"/>'+
            '<Cell N="LinePattern" V="'+(n.dash?2:1)+'"/>'+
            '<Cell N="LineWeight" V="'+inches(Math.max(n.strokeWidth||1,1)).toFixed(5)+'"/>'+
            '<Cell N="ShapeType" V="Line"/>'+
            geometrySection([[0,0],[1,0]],false,false)+
            '</Shape>';
    } else if(n.type==='path' || n.type==='polyline'){
      const segments=geometrySegments(n), points=segments.flatMap(s=>s.points);
      if(!points.length) return;
      const minX=Math.min(...points.map(p=>p.x)), minY=Math.min(...points.map(p=>p.y));
      const maxX=Math.max(...points.map(p=>p.x)), maxY=Math.max(...points.map(p=>p.y));
      const bw=Math.max(1,maxX-minX), bh=Math.max(1,maxY-minY);
      let row=1;
      const geometry=segments.map(s=>{
        const rel=p=>'<Cell N="X" V="'+((p.x-minX)/bw).toFixed(6)+'"/><Cell N="Y" V="'+(1-(p.y-minY)/bh).toFixed(6)+'"/>';
        let rows='<Row T="RelMoveTo" IX="'+row+++'">'+rel(s.points[0])+'</Row>';
        for(const p of s.points.slice(1)) rows+='<Row T="RelLineTo" IX="'+row+++'">'+rel(p)+'</Row>';
        if(s.closed) rows+='<Row T="RelLineTo" IX="'+row+++'">'+rel(s.points[0])+'</Row>';
        return rows;
      }).join('');
      xml='<Shape ID="'+ID+'" Type="Shape" LineStyle="0" FillStyle="0" TextStyle="0">'+
        '<Cell N="PinX" V="'+inches(minX+bw/2).toFixed(4)+'"/><Cell N="PinY" V="'+inches(c.height-(minY+bh/2)).toFixed(4)+'"/>'+
        '<Cell N="Width" V="'+inches(bw).toFixed(4)+'"/><Cell N="Height" V="'+inches(bh).toFixed(4)+'"/>'+
        '<Cell N="LocPinX" V="'+inches(bw/2).toFixed(4)+'"/><Cell N="LocPinY" V="'+inches(bh/2).toFixed(4)+'"/>'+
        fillCells(st)+(scene.svgSource&&n.arrow?'<Cell N="EndArrow" V="4"/>':'')+'<Section N="Geometry" IX="0"><Cell N="NoFill" V="'+(segments.some(s=>s.closed)?0:1)+'"/><Cell N="NoLine" V="0"/>'+geometry+'</Section></Shape>';
    } else if(n.type==='text'){
      const text = String(n.text).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
      // The Visio page is ten inches wide. SVG font sizes are canvas pixels,
      // so convert through that page scale instead of the PPTX point heuristic.
      // The old multiplier enlarged text by ~1.8x in Visio.
      const fontPx = Math.max(1, Number(n.fontSize)||16);
      const sizePt = fontPx*72/PX_PER_IN;
      // Visio wraps text to the shape's Width even when the SVG/PPTX text is
      // allowed to overhang its measured crop box. Size the native text box
      // from the font metrics as well, while preserving its original anchor.
      const lines = String(n.text).split(/\r?\n/);
      const glyphUnits = Math.max(...lines.map(line => Array.from(line).reduce((sum, ch) =>
        sum + (/[^\x00-\xff]/.test(ch) ? 1 : /[ilI.,:;!| ']/.test(ch) ? 0.3 : /[MW@#%]/.test(ch) ? 0.85 : 0.57), 0)));
      const pxPerPt = PX_PER_IN/72;
      const measuredW = Number.isFinite(Number(n.w)) ? Math.max(0,Number(n.w))*1.04 : 0;
      const boxW = Math.max(measuredW, (glyphUnits+1.2)*sizePt*pxPerPt, 20);
      const boxH = Math.max(fontPx*1.4, lines.length*sizePt*pxPerPt*1.35);
      const anchorX = n.anchor==='middle' ? n.x+Number(n.w||0)/2 :
        n.anchor==='end' ? n.x+Number(n.w||0)-boxW/2 : n.x+boxW/2;
      const anchorY = n.verticalAlign==='middle' ? n.y+Number(n.h||0)/2 : n.y+boxH/2;
      const textAngle=Number.isFinite(Number(n.rotation)) ? -Number(n.rotation)*Math.PI/180 : 0;
      xml = '<Shape ID="'+ID+'" Type="Shape" LineStyle="0" FillStyle="0" TextStyle="0">'+
            '<Cell N="PinX" V="'+inches(anchorX).toFixed(4)+'"/><Cell N="PinY" V="'+inches(c.height-anchorY).toFixed(4)+'"/>'+
            '<Cell N="Width" V="'+inches(boxW).toFixed(4)+'"/><Cell N="Height" V="'+inches(boxH).toFixed(4)+'"/>'+
            '<Cell N="LocPinX" V="'+inches(boxW/2).toFixed(4)+'"/><Cell N="LocPinY" V="'+inches(boxH/2).toFixed(4)+'"/>'+
            '<Cell N="Angle" V="'+textAngle.toFixed(6)+'"/>'+
            '<Cell N="FillForegnd" V="#FFFFFF"/><Cell N="FillPattern" V="0"/>'+
            '<Cell N="LinePattern" V="0"/>'+
            '<Cell N="VerticalAlign" V="'+(n.verticalAlign==='middle'?1:0)+'"/><Cell N="HorzAlign" V="'+(n.anchor==='middle'?1:(n.anchor==='end'?2:0))+'"/>'+
            '<Cell N="ShapeType" V="Text"/>'+
            '<Section N="Character"><Row IX="0"><Cell N="Size" V="'+(sizePt/72).toFixed(5)+'"/>'+
              '<Cell N="Color" V="#'+exportColor(n.fill,'000000')+'"/><Cell N="Style" V="'+(n.bold?1:0)+'"/>'+
              '<Cell N="Font" V="'+xmlEscape(font||n.fontFamily||'Arial')+'"/></Row></Section>'+
            '<Text>'+text+'</Text>'+
            '</Shape>';
    } else {
      // Unsupported primitive: keep a dashed placeholder so nothing silently vanishes.
      xml = '<Shape ID="'+ID+'" Type="Shape" LineStyle="0" FillStyle="0" TextStyle="0">'+
            '<Cell N="PinX" V="'+inches(n.x+n.w/2).toFixed(4)+'"/><Cell N="PinY" V="'+inches(c.height-(n.y+n.h/2)).toFixed(4)+'"/>'+
            '<Cell N="Width" V="'+inches(Math.max(n.w,4)).toFixed(4)+'"/><Cell N="Height" V="'+inches(Math.max(n.h,4)).toFixed(4)+'"/>'+
            '<Cell N="FillPattern" V="0"/><Cell N="LinePattern" V="2"/>'+
            '<Cell N="LineColor" V="#BFBFBF"/>'+
            '<Cell N="ShapeType" V="Rectangle"/></Shape>';
    }
    shapes.push(xml);
  });

  function fillCells(st){
    const parts = [];
    parts.push('<Cell N="FillForegnd" V="#'+exportColor(st.fill,'FFFFFF')+'"/>');
    parts.push('<Cell N="FillPattern" V="'+(st.fill && st.fill!=='none' ? 1 : 0)+'"/>');
    parts.push('<Cell N="LineColor" V="#'+exportColor(st.line,'000000')+'"/>');
    parts.push('<Cell N="LinePattern" V="'+(st.line && st.line!=='none' ? (st.dash?2:1) : 0)+'"/>');
    parts.push('<Cell N="LineWeight" V="'+inches(Math.max(st.weight,1)).toFixed(5)+'"/>');
    return parts.join('');
  }

  const pageWidth = inches(c.width).toFixed(4), pageHeight = inches(c.height).toFixed(4);

  // The page part is a PageContents document holding the shapes. The drawing-level
  // VisioDocument, its page list and the page properties live in the other parts.
  const pageXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'+
    '<PageContents xmlns="http://schemas.microsoft.com/office/visio/2012/main" '+
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xml:space="preserve">'+
    '<Shapes>'+shapes.join('')+'</Shapes>'+
    '</PageContents>';

  const pageRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'+
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+
    mediaRels.map(r=>'<Relationship Id="'+r.id+'" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="'+r.target+'"/>').join('')+
    '</Relationships>';

  const contentTypes = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'+
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'+
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'+
    '<Default Extension="xml" ContentType="application/xml"/>'+
    (media.some(m=>/\.png$/i.test(m.name)) ? '<Default Extension="png" ContentType="image/png"/>' : '')+
    (media.some(m=>/\.jpe?g$/i.test(m.name)) ? '<Default Extension="jpeg" ContentType="image/jpeg"/>' : '')+
    (media.some(m=>/\.gif$/i.test(m.name)) ? '<Default Extension="gif" ContentType="image/gif"/>' : '')+
    (media.some(m=>/\.webp$/i.test(m.name)) ? '<Default Extension="webp" ContentType="image/webp"/>' : '')+
    '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>'+
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'+
    '<Override PartName="/visio/document.xml" ContentType="application/vnd.ms-visio.drawing.main+xml"/>'+
    '<Override PartName="/visio/pages/pages.xml" ContentType="application/vnd.ms-visio.pages+xml"/>'+
    '<Override PartName="/visio/pages/page1.xml" ContentType="application/vnd.ms-visio.page+xml"/>'+
    '<Override PartName="/visio/windows.xml" ContentType="application/vnd.ms-visio.windows+xml"/>'+
    '</Types>';

  const rootRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'+
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+
    '<Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/document" Target="visio/document.xml"/>'+
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>'+
    '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>'+
    '</Relationships>';

  const docRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'+
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+
    '<Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/pages" Target="pages/pages.xml"/>'+
    '<Relationship Id="rId2" Type="http://schemas.microsoft.com/visio/2010/relationships/windows" Target="windows.xml"/>'+
    '</Relationships>';

  const documentXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'+
    '<VisioDocument xmlns="http://schemas.microsoft.com/office/visio/2012/main" xml:space="preserve">'+
    '<DocumentSettings TopPage="0" DefaultTextStyle="0" DefaultLineStyle="0" DefaultFillStyle="0"/>'+
    '<Colors/><FaceNames/><StyleSheets/>'+
    '</VisioDocument>';

  const pagesXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'+
    '<Pages xmlns="http://schemas.microsoft.com/office/visio/2012/main" '+
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xml:space="preserve">'+
    '<Page ID="0" NameU="FigureForge" Name="FigureForge" ViewScale="-1" ViewCenterX="'+(c.width/2/PX_PER_IN).toFixed(4)+'" ViewCenterY="'+(c.height/2/PX_PER_IN).toFixed(4)+'">'+
    '<PageSheet LineStyle="0" FillStyle="0" TextStyle="0">'+
      '<Cell N="PageWidth" V="'+pageWidth+'" U="IN"/><Cell N="PageHeight" V="'+pageHeight+'" U="IN"/>'+
      '<Cell N="PageScale" V="1"/><Cell N="DrawingScale" V="1"/>'+
    '</PageSheet>'+
    '<Rel r:id="rId1"/>'+
    '</Page></Pages>';

  const pagesRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'+
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+
    '<Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/page" Target="page1.xml"/>'+
    '</Relationships>';

  const windowsXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'+
    '<Windows xmlns="http://schemas.microsoft.com/office/visio/2012/main" ClientWidth="1600" ClientHeight="900"/>';

  const appXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'+
    '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">'+
    '<Application>FigureForge</Application><Company></Company></Properties>';

  const coreXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'+
    '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" '+
    'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'+
    '<dc:title>FigureForge editable figure</dc:title><dc:creator>FigureForge</dc:creator>'+
    '<cp:lastModifiedBy>FigureForge</cp:lastModifiedBy>'+
    '<dcterms:created xsi:type="dcterms:W3CDTF">'+new Date().toISOString()+'</dcterms:created>'+
    '</cp:coreProperties>';

  return [
    { name:'[Content_Types].xml', data:contentTypes },
    { name:'_rels/.rels', data:rootRels },
    { name:'docProps/app.xml', data:appXml },
    { name:'docProps/core.xml', data:coreXml },
    { name:'visio/document.xml', data:documentXml },
    { name:'visio/_rels/document.xml.rels', data:docRels },
    { name:'visio/pages/pages.xml', data:pagesXml },
    { name:'visio/pages/_rels/pages.xml.rels', data:pagesRels },
    { name:'visio/pages/page1.xml', data:pageXml },
    { name:'visio/pages/_rels/page1.xml.rels', data:pageRels },
    { name:'visio/windows.xml', data:windowsXml },
  ].concat(media.map(m=>({ name:m.name, data:m.bytes })));
}

function crc32(bytes){
  let table = crc32.table;
  if(!table){
    table = crc32.table = new Uint32Array(256);
    for(let n=0;n<256;n++){
      let c = n;
      for(let k=0;k<8;k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      table[n] = c >>> 0;
    }
  }
  let crc = 0xFFFFFFFF;
  for(let i=0;i<bytes.length;i++) crc = (crc >>> 8) ^ table[(crc ^ bytes[i]) & 0xFF];
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function zipStore(files){
  const enc = new TextEncoder();
  const chunks = [];
  const central = [];
  let offset = 0;
  const now = new Date();
  const dosTime = ((now.getHours()<<11) | (now.getMinutes()<<5) | Math.floor(now.getSeconds()/2)) & 0xFFFF;
  const dosDate = (((now.getFullYear()-1980)<<9) | ((now.getMonth()+1)<<5) | now.getDate()) & 0xFFFF;

  files.forEach(function(f){
    const nameBytes = enc.encode(f.name);
    const dataBytes = typeof f.data === 'string' ? enc.encode(f.data) : f.data;
    const crc = crc32(dataBytes);
    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0, true);
    lv.setUint16(8, 0, true);            // stored
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, dataBytes.length, true);
    lv.setUint32(22, dataBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    chunks.push(local, dataBytes);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, dataBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    central.push(cd);

    offset += local.length + dataBytes.length;
  });

  const centralSize = central.reduce((a,c)=>a+c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  return new Blob(chunks.concat(central, [end]), { type:'application/vnd.ms-visio.drawing' });
}

function loadImage(dataUrl){
  return new Promise(function(resolve, reject){
    const im = new Image();
    im.onload = function(){ resolve(im); };
    im.onerror = function(){ reject(new Error('image decode failed')); };
    im.src = dataUrl;
  });
}

function sceneToSvgString(scene){
  scene=expandEditableTextPaths(scene);
  const raw = scene.canvas || {};
  const W = Number(raw.width || raw.w || EXPORT_CANVAS.w), H = Number(raw.height || raw.h || EXPORT_CANVAS.h);
  const color = function(v, fallback){
    const s = String(v == null ? '' : v).trim();
    if(/^[a-f0-9]{6}$/i.test(s)) return '#'+s;
    if(!s || s === 'none' || s === 'transparent') return s || (fallback || 'none');
    return (/^#|^rgb\(|^rgba\(|^hsl\(|^hsla\(|^[a-z]+$/i.test(s)) ? s : ('#' + s);
  };
  const num = function(v, d){ const n = Number(v); return Number.isFinite(n) ? n : (d || 0); };
  const parts = ['<?xml version="1.0" encoding="UTF-8"?>',
    '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ' +
    'viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '">',
    '<defs><marker id="ff-arrow" markerWidth="10" markerHeight="10" refX="8" refY="4" orient="auto"><path d="M0 0L8 4L0 8Z" fill="#334155"/></marker></defs>',
    '<rect x="0" y="0" width="' + W + '" height="' + H + '" fill="#ffffff"/>'];
  (scene.nodes || []).forEach(function(n, i){
    if(n.export === false) return;
    const id = escapeSvgAttr(n.id || ('n' + i));
    const x=num(n.x), y=num(n.y), w=Math.max(0,num(n.w)), h=Math.max(0,num(n.h));
    const stroke = color(n.stroke, 'none');let fill = color(n.fill, 'none');
    if(n.gradient?.stops?.length>=2){const a=Number(n.gradient.angle||0)*Math.PI/180,dx=Math.cos(a)*50,dy=Math.sin(a)*50;
      parts.push('<defs><linearGradient id="grad'+i+'" x1="'+(50-dx)+'%" y1="'+(50-dy)+'%" x2="'+(50+dx)+'%" y2="'+(50+dy)+'%">'+n.gradient.stops.map(s=>'<stop offset="'+Math.max(0,Math.min(1,Number(s.offset)))*100+'%" stop-color="'+escapeSvgAttr(s.color)+'"/>').join('')+'</linearGradient></defs>');fill='url(#grad'+i+')';}
    if(n.arrow)parts.push('<defs><marker id="arrow'+i+'" markerWidth="8" markerHeight="8" refX="8" refY="4" orient="auto"><path d="M0 0L8 4L0 8Z" fill="'+stroke+'"/></marker></defs>');
    if(n.arrowStart)parts.push('<defs><marker id="arrowStart'+i+'" markerWidth="8" markerHeight="8" refX="0" refY="4" orient="auto"><path d="M8 0L0 4L8 8Z" fill="'+stroke+'"/></marker></defs>');
    const markers=(n.arrow?' marker-end="url(#arrow'+i+')"':'')+(n.arrowStart?' marker-start="url(#arrowStart'+i+')"':'');
    const sw = Math.max(0,num(n.strokeWidth,1));
    const rawDash = n.dash || n.dashed || n.strokeDasharray;
    const dashValues = Array.isArray(rawDash) ? rawDash : typeof rawDash === 'string' ? rawDash.trim().split(/[\s,]+/).map(Number) : null;
    const dash = dashValues?.length && dashValues.every(v=>typeof v==='number' && Number.isFinite(v) && v>=0) && dashValues.some(v=>v>0)
      ? ' stroke-dasharray="'+dashValues.join(' ')+'"' : rawDash===true ? ' stroke-dasharray="8 6"' : '';
    const frame=n.type!=='text'&&num(n.rotation)?editableShapeFrame(n):null;
    if(frame)parts.push('<g transform="rotate('+num(n.rotation)+' '+(frame.x+frame.w/2)+' '+(frame.y+frame.h/2)+')">');
    if(n.type === 'image'){
      parts.push('<image id="'+id+'" data-role="image" data-editable="true" x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+'" preserveAspectRatio="none" href="'+escapeSvgAttr(n.href||'')+'" xlink:href="'+escapeSvgAttr(n.href||'')+'"/>');
    } else if(n.type === 'text'){
      const anchor = n.anchor==='middle' ? 'middle' : (n.anchor==='end' ? 'end' : 'start');
      const tx = anchor==='middle' ? x+w/2 : anchor==='end' ? x+w : x;
      const fitted=scene.svgSource ? {text:String(n.text||''),fontSize:Math.max(1,num(n.fontSize,16))} : layoutEditableText(n.text,{...n,fontSize:num(n.fontSize,16)});
      const fs=fitted.fontSize, lines=fitted.text.split(/\r?\n/), lineH=fs*1.14;
      const measuredBaseline=scene.svgSource&&Number.isFinite(Number(n.baselineRatio));
      const ty=measuredBaseline ? y+Number(n.baselineRatio)*h :
        (n.verticalAlign==='middle' ? y+(h-lines.length*lineH)/2+fs*.86 : y+fs*.84);
      const rotation=Number.isFinite(Number(n.rotation))&&Number(n.rotation)!==0?' transform="rotate('+num(n.rotation)+' '+(x+w/2)+' '+(y+h/2)+')"':'';
      parts.push('<text id="'+id+'" data-role="label" data-editable="true" x="'+tx+'" y="'+ty+'" text-anchor="'+anchor+'"'+rotation+' font-family="'+escapeSvgAttr(n.fontFamily||'Arial, Helvetica, sans-serif')+'" font-size="'+fs+'" fill="'+color(n.fill,'#111827')+'"'+(n.bold?' font-weight="bold"':'')+(n.italic?' font-style="italic"':'')+'>'+lines.map((line,j)=>'<tspan x="'+tx+'" dy="'+(j?lineH:0)+'">'+xmlEscape(line)+'</tspan>').join('')+'</text>');
    } else if(n.type === 'rect'){
      parts.push('<rect id="'+id+'" data-editable="true" x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+'" rx="'+Math.max(0,num(n.radius))+'" fill="'+fill+'" stroke="'+stroke+'" stroke-width="'+sw+'"'+dash+'/>');
    } else if(n.type === 'ellipse'){
      parts.push('<ellipse id="'+id+'" data-editable="true" cx="'+(x+w/2)+'" cy="'+(y+h/2)+'" rx="'+(w/2)+'" ry="'+(h/2)+'" fill="'+fill+'" stroke="'+stroke+'" stroke-width="'+sw+'"'+dash+'/>');
    } else if(n.type === 'line'){
      parts.push('<line id="'+id+'" data-editable="true" x1="'+x+'" y1="'+y+'" x2="'+num(n.x2,x+w)+'" y2="'+num(n.y2,y+h)+'" stroke="'+color(n.stroke,'#334155')+'" stroke-width="'+sw+'" fill="none"'+markers+dash+'/>');
    } else if(n.type === 'polyline'){
      parts.push('<'+(n.closed?'polygon':'polyline')+' id="'+id+'" data-editable="true" points="'+escapeSvgAttr(n.points||'')+'" fill="'+fill+'" stroke="'+stroke+'" stroke-width="'+sw+'"'+markers+dash+'/>');
    } else if(n.type === 'path'){
      parts.push('<path id="'+id+'" data-editable="true" d="'+escapeSvgAttr(n.d||'')+'" fill="'+fill+'" stroke="'+stroke+'" stroke-width="'+sw+'"'+markers+dash+'/>');
    }
    if(frame)parts.push('</g>');
  });
  parts.push('</svg>');
  return parts.join('\n');
}

async function compareEditableRender(sourceCanvas,scene,region){
  const view=region||{x:0,y:0,w:sourceCanvas.width,h:sourceCanvas.height};
  const scale=Math.min(1,(region?1600:720)/Math.max(view.w,view.h));
  const renderW=Math.max(1,Math.round(view.w*scale));
  const renderH=Math.max(1,Math.round(view.h*scale));
  const ref=document.createElement('canvas'),out=document.createElement('canvas');
  ref.width=out.width=renderW; ref.height=out.height=renderH;
  const rc=ref.getContext('2d',{willReadFrequently:true});
  const oc=out.getContext('2d',{willReadFrequently:true});
  rc.fillStyle=oc.fillStyle='#ffffff';
  rc.fillRect(0,0,renderW,renderH); oc.fillRect(0,0,renderW,renderH);
  rc.drawImage(sourceCanvas,view.x,view.y,view.w,view.h,0,0,renderW,renderH);
  const raster=typeof scene==='string'&&/^data:image\/(png|jpeg|webp);/i.test(scene);
  const url=raster?scene:URL.createObjectURL(new Blob([typeof scene==='string'?scene:sceneToSvgString(scene)],{type:'image/svg+xml'}));
  try{oc.drawImage(await loadImage(url),-view.x*scale,-view.y*scale,sourceCanvas.width*scale,sourceCanvas.height*scale);}
  finally{if(!raster)URL.revokeObjectURL(url);}
  // Overlapping model crops are trimmed to their non-overlapping cores during
  // export. Score only that retained area when ranking repair candidates.
  const x0=0,y0=0,x1=renderW,y1=renderH;
  const w=x1-x0,h=y1-y0;
  const a=rc.getImageData(x0,y0,w,h).data,b=oc.getImageData(x0,y0,w,h).data;
  const pixels=w*h,sourceMask=new Uint8Array(pixels),renderMask=new Uint8Array(pixels);
  const sourceDark=new Uint8Array(pixels),renderDark=new Uint8Array(pixels);
  const sourceEdge=new Uint8Array(pixels),renderEdge=new Uint8Array(pixels);
  const sourceGray=new Uint8Array(pixels),renderGray=new Uint8Array(pixels);
  let sourceInkPixels=0,sourceDarkPixels=0,unionPixels=0,colorError=0;
  for(let p=0;p<pixels;p++){
    const i=p*4;
    sourceGray[p]=Math.round(.299*a[i]+.587*a[i+1]+.114*a[i+2]);
    renderGray[p]=Math.round(.299*b[i]+.587*b[i+1]+.114*b[i+2]);
    sourceMask[p]=Math.min(a[i],a[i+1],a[i+2])<242?1:0;
    renderMask[p]=Math.min(b[i],b[i+1],b[i+2])<242?1:0;
    // Pale panel fills must not count as evidence that labels and fine strokes survived.
    sourceDark[p]=sourceGray[p]<185?1:0;
    renderDark[p]=renderGray[p]<185?1:0;
    sourceInkPixels+=sourceMask[p];
    sourceDarkPixels+=sourceDark[p];
    if(sourceMask[p]||renderMask[p]){
      unionPixels++;
      colorError+=(Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2]))/(3*255);
    }
  }
  // A white page used to dominate the score. Compare ink coverage and line
  // placement instead; allow a two-pixel rasterization tolerance for fonts.
  for(let y=1;y<h-1;y++) for(let x=1;x<w-1;x++){
    const p=y*w+x;
    sourceEdge[p]=(Math.abs(sourceGray[p-1]-sourceGray[p+1])>36||
      Math.abs(sourceGray[p-w]-sourceGray[p+w])>36)?1:0;
    renderEdge[p]=(Math.abs(renderGray[p-1]-renderGray[p+1])>36||
      Math.abs(renderGray[p-w]-renderGray[p+w])>36)?1:0;
  }
  const near=(mask,p,radius)=>{
    const x=p%w,y=Math.floor(p/w);
    for(let dy=-radius;dy<=radius;dy++){
      const yy=y+dy;if(yy<0||yy>=h) continue;
      for(let dx=-radius;dx<=radius;dx++){
        const xx=x+dx;if(xx>=0&&xx<w&&mask[yy*w+xx]) return true;
      }
    }
    return false;
  };
  const overlap=(left,right,radius)=>{
    let count=0,matched=0;
    for(let p=0;p<pixels;p++) if(left[p]){count++;if(near(right,p,radius)) matched++;}
    return count?matched/count:1;
  };
  const harmonic=(a,b)=>a+b?2*a*b/(a+b):0;
  const inkF1=harmonic(overlap(sourceMask,renderMask,1),overlap(renderMask,sourceMask,1));
  const edgeF1=harmonic(overlap(sourceEdge,renderEdge,2),overlap(renderEdge,sourceEdge,2));
  const darkRecall=overlap(sourceDark,renderDark,1);
  const darkF1=harmonic(darkRecall,overlap(renderDark,sourceDark,1));
  // Inspect spatial coverage as well as global averages. A missing caption or
  // panel cannot be hidden by a large, correctly colored background elsewhere.
  // Finer cells expose a missed small icon or arrow that a whole panel can hide.
  const columns=10,rows=8,cellSource=new Uint32Array(columns*rows),cellMatched=new Uint32Array(columns*rows);
  for(let p=0;p<pixels;p++) if(sourceDark[p]){
    const x=p%w,y=Math.floor(p/w);
    const cell=Math.min(rows-1,Math.floor(y*rows/h))*columns+
      Math.min(columns-1,Math.floor(x*columns/w));
    cellSource[cell]++;
    if(near(renderDark,p,1)) cellMatched[cell]++;
  }
  const cellRecalls=[],weakRegions=[];
  for(let cell=0;cell<cellSource.length;cell++){
    if(cellSource[cell]>=Math.max(12,Math.round(pixels/(columns*rows)*.002))){
      const recall=cellMatched[cell]/cellSource[cell];
      cellRecalls.push(recall);
      weakRegions.push({x:Math.round(view.x+(cell%columns)*w/columns/scale),
        y:Math.round(view.y+Math.floor(cell/columns)*h/rows/scale),
        w:Math.round(w/columns/scale),h:Math.round(h/rows/scale),
        recall:Math.round(recall*1000)/1000});
    }
  }
  cellRecalls.sort((a,b)=>a-b);
  weakRegions.sort((a,b)=>a.recall-b.recall);
  const localRecall=cellRecalls.length
    ? cellRecalls[Math.min(cellRecalls.length-1,Math.floor(cellRecalls.length*.2))]
    : darkRecall;
  const colorSimilarity=1-colorError/Math.max(1,unionPixels);
  const rawScore=.15*inkF1+.25*edgeF1+.45*darkF1+.15*colorSimilarity;
  const score=Math.max(0,Math.min(1,rawScore,.3+.7*localRecall));
  return {score,inkF1,edgeF1,darkF1,darkRecall,localRecall,colorSimilarity,
    inkFraction:sourceInkPixels/pixels,darkFraction:sourceDarkPixels/pixels,
    weakRegions:weakRegions.slice(0,5),preview:out.toDataURL('image/png')};
}

function editableScenePrompt(W,H,paper){
  return typographyTolerance+rasterRecognitionPolicy+'Reconstruct this image as an editable vector scene. The reference image is the source of truth. Return STRICT JSON only, with schema {"canvas":{"width":'+W+',"height":'+H+'},"regions":[{"id":"panel_1","kind":"chart|table|flow|panel|photo","x":0,"y":0,"w":100,"h":100}],"nodes":[...]}. COMPLETENESS CONTRACT: This is an exact tracing task, not a schematic summary. Output every visible instance, including repeated small details. Apply category-specific rules only where that content appears: connected diagrams require every visible node, edge, arrowhead and label with their actual topology and opacity; icons and illustrations require their visible outlines and interior components; charts require axes, ticks, legends and data marks; tables require a shared editable grid, cell fills and each cell text; repeated groups require their individual contents. Do not assume any category exists or impose a standard icon anatomy. Preserve actual panel fills, heading backgrounds and badges where present. Measure each outer panel and inner card corner: for every visibly rounded rectangle include a nonzero radius matching the source; never omit radius and silently turn a rounded frame square. Preserve frame stroke width, dash pattern, and the exact overlap of header bands with rounded frames in back-to-front paint order. Transcribe mathematical glyphs visually: use separate text nodes for visibly raised/lowered scripts, fraction numerator and denominator, and a line for each fraction bar; do not expose LaTeX commands or literal markup absent from the image. Match visible font family, weight, glyph height and line wrapping, including serif headings and multiline labels. If the exact font family cannot be established from the pixels, use the matching generic serif or sans-serif family instead of guessing a named decorative font. Estimate text size from visible ink and preserve readable layout; slight font or size differences are acceptable under the typography acceptance policy. Before emitting each region, count its visible nodes, edges, cards, icon parts, table rows and columns against the source and include every one; do not treat a descriptive text node as geometry. There is no target node count and no need to economize by discarding detail. First inspect the entire source at its exact pixel dimensions and locate every panel boundary. Systematically inspect the image from top to bottom, left to right, then revisit dense charts, tables, legends, icons and small labels. Measure all coordinates against the FULL supplied canvas, never against a mentally resized preview. Verify each panel boundary and every object center against the original image before emitting JSON. Preserve the measured panel proportions, whitespace and alignment; never redesign the layout. Use the independently collected source checklist to provide the COMPLETE object catalog and semantic regions. Choose the region count from actual content, without a quota. Keep each entire chart (axes, ticks, legend, data and title), table, or connected local flow in ONE region. Prefer flat non-overlapping regions covering all content, including captions. Assign node owner to its region id; global connectors may remain unowned. Independently assign sourceItemId to every node that belongs to an item in the supplied source inventory, using that exact inventory item id. Choose the most specific item that owns the primitive; an arrow shaft and its heads share their connector item id. This sourceItemId is replacement lineage, not a scene region id or an invented label. Use null only for global backgrounds or objects genuinely absent from the inventory. Retain this lineage even when guessed geometry crosses the inventory item bounds. This is the WHOLE IMAGE object catalog. Give every object a unique string id; retain each cross-region arrow, icon and text label exactly once as a complete object. Every node MUST have a string "type" field, for example {"type":"rect","x":1,"y":2,"w":3,"h":4}; never nest it as {"rect":{...}}. Use pixel coordinates in the supplied canvas. Extract every visible primitive separately: panel/group rectangles, rounded boxes, dashed frames, circles, graph nodes, individual small squares, arrows/lines, connectors, paths, and every readable text label. Transcribe each visible text line exactly, preserving capitalization, punctuation, mathematical symbols and line breaks. Use ONE text node for each complete continuous label or line, except visibly positioned mathematical scripts, numerators and denominators which require separate measured text nodes as specified above; never split a word or label into several text nodes at a crop edge, duplicate its overlapping characters, or combine unrelated nearby labels. Estimate fontSize from visible glyph height, not the surrounding box. Give the line a tight x,y,w,h bounding box that does not overlap other labels. If text content cannot be read, do not invent characters. Preserve all independently visible surrounding boxes, marks, connectors and geometry; uncertainty about text never permits omitting the object or its region. Text must be OCR transcription, not a description. Inspect dense modules for short connectors, dashed returns, repeated tiny boxes and axis ticks before returning JSON. Keep adjacent boxes, graph nodes and arrows as separate objects. For curved arrows and rings use path d with SVG M/L/C/Q/A/Z commands; preserve true arcs and curves rather than polygonal approximations. For rotated text set rotation in degrees. For 90/270-degree labels, x,y,w,h MUST describe the visible box AFTER rotation (a vertical label has a narrow w and tall h), not a horizontal layout box; retain the visible box center. For text following a ring or arc use a text node with textPath:{d:"M ... A ...",startOffset:0.5}; keep the text transcribed as editable characters. Treat each small icon, chart, and dense module as a collection of distinct primitives. Assign each outline, interior mark, text label, and connector its own unique ID; preserve the full geometry of every object across crop boundaries. This global catalog establishes stable object IDs; later patches may add genuinely missed objects. Do not reduce this first pass to a layout skeleton. Inspect every region and include small internal lines and shapes now; do not defer missing objects to later crop requests. For 3D-looking bars, cubes, prisms, or beveled objects, draw the front, top, and side faces as separate closed polygons with their own fill colors and edges; never flatten them to a rectangle. Preserve geometry and layer order. Do not return a single full-canvas bitmap as a substitute. For every line or arrow, both endpoints must coincide with visible endpoints in the supplied source. Never use (0,0), a crop corner, or a crop edge as a placeholder endpoint. Do not invent unseen line geometry; retain all confirmed visible segments and adjacent shapes even when a connection is uncertain. Node types are rect {x,y,w,h,radius,fill,stroke,strokeWidth,dash}, ellipse {x,y,w,h,fill,stroke,strokeWidth}, line {x,y,x2,y2,stroke,strokeWidth,arrow,dash}, polyline {points,closed,fill,stroke,strokeWidth}, path {d,fill,stroke,strokeWidth}, text {x,y,w,h,text,fontSize,fill,fontFamily,bold,italic,anchor,rotation,textPath}, and image {x,y,w,h,href}. Apply the photographic content exception above; image nodes use measured source crop bounds and an empty href, which the application fills from the original pixels. For EACH region check in order: outer frames and backgrounds; text; icon outlines and internal lines; connectors and arrowheads; axes and every tick; legends; every repeated small square; every face of 3D objects. Enumerate repeated instances individually, never substitute a representative or summary. Before submitting, revisit every region and category against the original and add omissions. Keep z-order from background to foreground. Use compact JSON with no commentary or repeated descriptions. Omit optional properties only when their default preserves appearance; retain geometry, IDs, owners, text, necessary styles and paint order. Colors may be hex. Keep coordinates and dimensions inside the canvas. Paper context, used only to disambiguate text, follows:\n'+String(paper||'').slice(0,1800);
}

function sceneNumber(v, fallback){
  const n=Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function materializeEditableScene(raw,W,H,{textX='box'}={}){
  const rawNodes=expandStructuredNodes(extractEditableNodes(raw));
  const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,sceneNumber(v,lo)));
  const cleanColor=(v,fallback)=>{
    if(v&&typeof v==='object')v=v.color??v.value??v.stops?.[0]?.color;
    const value=String(v==null?'':v).trim();
    if(/^[a-f0-9]{6}$/i.test(value)) return '#'+value;
    if(!value || value==='none' || value==='transparent') return value||fallback;
    if(CSS.supports('color',value)){
      const c=document.createElement('canvas');c.width=c.height=1;
      const ctx=c.getContext('2d');ctx.fillStyle=value;ctx.fillRect(0,0,1,1);
      if(ctx.getImageData(0,0,1,1).data[3]===0)return 'transparent';
      return '#'+Array.from(ctx.getImageData(0,0,1,1).data).slice(0,3).map(v=>v.toString(16).padStart(2,'0')).join('');
    }
    throw new Error('Invalid scene color: '+value.slice(0,80));
  };
  const pick=(o,keys,fallback)=>{
    for(const k of keys){
      if(o[k]!==undefined && o[k]!==null && o[k]!=='') return o[k];
    }
    return fallback;
  };
  const out=[];
  rawNodes.forEach(function(n,i){
    if(!n || typeof n!=='object') return;
    let type=String(pick(n,['type','kind','shape','nodeType'],'')).toLowerCase().replace(/[\s_-]+/g,'');
    const sourceType=type;
    if(!type && (n.text!=null || n.content!=null || n.label!=null)) type='text';
    const aliases={
      rectangle:'rect',roundedrectangle:'rect',roundrect:'rect',box:'rect',group:'rect',panel:'rect',container:'rect',
      circle:'ellipse',oval:'ellipse',polygon:'polyline',
      arrow:'line',connector:'line',segment:'line',
      label:'text',caption:'text',
      bitmap:'image',photo:'image',raster:'image'
    };
    type=aliases[type]||type;
    const lineStart=n.start||n.from||{};
    const lineEnd=n.end||n.to||{};
    let xRaw=type==='line' ? pick(n,['x','x1','startX','fromX'],pick(lineStart,['x'],null)) : pick(n,['x','left','cx'],null);
    const textAnchorX=type==='text' ? pick(n,['anchorX'],null) : null;
    if(textAnchorX!==null) xRaw=textAnchorX;
    let yRaw=type==='line' ? pick(n,['y','y1','startY','fromY'],pick(lineStart,['y'],null)) : pick(n,['y','top','cy'],null);
    // Vision APIs commonly describe circles by their centre and radius.
    // Convert that convention to the bounding box used by every exporter.
    const centreX=pick(n,['cx','centerX'],null), centreY=pick(n,['cy','centerY'],null);
    const radiusX=sourceType==='circle' ? pick(n,['r','radius'],null) : pick(n,['rx'],null);
    const radiusY=sourceType==='circle' ? radiusX : pick(n,['ry'],null);
    const centredEllipse=type==='ellipse' && centreX!==null && centreY!==null &&
      radiusX!==null && radiusY!==null &&
      pick(n,['x','left','w','width'],null)===null &&
      pick(n,['y','top','h','height'],null)===null;
    if(centredEllipse){
      xRaw=sceneNumber(centreX,0)-sceneNumber(radiusX,0);
      yRaw=sceneNumber(centreY,0)-sceneNumber(radiusY,0);
    }
    // A missing position must never silently become the tile origin. That
    // produced hundreds of spurious diagonals in real Ark vision output.
    if((xRaw===null || yRaw===null) && type!=='polyline' && type!=='path') return;
    const right=pick(n,['right'],null);
    const bottom=pick(n,['bottom'],null);
    const estimatedTextWidth=type==='text' ? Math.max(1,
      sceneNumber(pick(n,['fontSize','font_size','size'],18),18)*0.57*
      String(pick(n,['text','content','label','value'],'')).length) : 1;
    const wRaw=centredEllipse ? 2*sceneNumber(radiusX,0) : pick(n,['w','width'],right!=null?sceneNumber(right,0)-sceneNumber(xRaw,0):estimatedTextWidth);
    const hRaw=centredEllipse ? 2*sceneNumber(radiusY,0) : pick(n,['h','height'],bottom!=null?sceneNumber(bottom,0)-sceneNumber(yRaw,0):
      (type==='text'?sceneNumber(pick(n,['fontSize','font_size','size'],18),18)*1.2:1));
    // Text can legitimately start outside a tile and continue in the next.
    // Clamping it to zero changed both its anchor and seam-stitching geometry.
    const x=type==='text'?clamp(xRaw??0,-W,W):clamp(xRaw??0,0,W);
    const y=type==='text'?clamp(yRaw??0,-H,H):clamp(yRaw??0,0,H);
    const w=type==='text'?clamp(wRaw,1,2*W):clamp(wRaw,1,Math.max(1,W-x));
    const h=type==='text'?clamp(hRaw,1,2*H):clamp(hRaw,1,Math.max(1,H-y));
    const rawFill=pick(n,['fill','fillColor','background'],'');
    const rawGradient=n.gradient||(rawFill&&typeof rawFill==='object'&&Array.isArray(rawFill.stops)?rawFill:undefined);
    const gradient=rawGradient?{...rawGradient,stops:(rawGradient.stops||[]).map(s=>({...s,color:cleanColor(s.color,'#ffffff')}))}:undefined;
    const base={
      id:String(n.id||('v'+i)),
      x,y,w,h,version:Number(n.version)||0,parentId:n.parentId,owner:n.owner,sourceItemId:typeof n.sourceItemId==='string'?n.sourceItemId:undefined,gradient,cellBounds:n.cellBounds,
      fill:cleanColor(rawFill,'none'),
      stroke:cleanColor(pick(n,['stroke','strokeColor','borderColor'],''),type==='line'?'#334155':'none'),
      strokeWidth:clamp(pick(n,['strokeWidth','lineWidth','borderWidth'],1),0,12),
      rotation:clamp(pick(n,['rotation','angle','rotate'],0),-360,360),
      dash:Array.isArray(n.dash||n.dashed||n.strokeDasharray) ? [...(n.dash||n.dashed||n.strokeDasharray)] : (n.dash||n.dashed||n.strokeDasharray||false)
    };
    if(type==='rect') out.push(Object.assign(base,{
      type:'rect',
      radius:clamp(pick(n,['radius','cornerRadius','r','rx','ry'],0),0,Math.min(w,h)/2)
    }));
    else if(type==='ellipse') out.push(Object.assign(base,{type:'ellipse'}));
    else if(type==='line'){
      const endX=pick(n,['x2','endX','toX','right'],pick(lineEnd,['x'],
        n.w!=null||n.width!=null ? sceneNumber(xRaw,0)+sceneNumber(pick(n,['w','width'],0),0) : null));
      const endY=pick(n,['y2','endY','toY','bottom'],pick(lineEnd,['y'],
        n.h!=null||n.height!=null ? sceneNumber(yRaw,0)+sceneNumber(pick(n,['h','height'],0),0) : null));
      if(endX===null || endY===null) return;
      const x2=clamp(endX,0,W), y2=clamp(endY,0,H);
      if(Math.hypot(x2-x,y2-y)<0.5) return;
      out.push(Object.assign(base,{
        type:'line',x2,y2,
        arrow:!!(n.arrow||n.arrowEnd||n.markerEnd||n.arrowhead),arrowStart:!!(n.arrowStart||n.markerStart)
      }));
    }
    else if(type==='polyline' && pick(n,['points','vertices'],'')){
      const vertices=pick(n,['points','vertices'],[]);
      const points=Array.isArray(vertices) ? vertices.map(p=>Array.isArray(p)?p.join(','):(p&&typeof p==='object'?p.x+','+p.y:String(p))).join(' ') : String(vertices);
      out.push(Object.assign(base,{type:'polyline',points,arrow:!!(n.arrow||n.arrowEnd||n.markerEnd||n.arrowhead),arrowStart:!!(n.arrowStart||n.markerStart),closed:!!(n.closed||n.isClosed||String(n.type).toLowerCase()==='polygon')}));
    }
    else if(type==='path' && pick(n,['d','path'],'')){
      const d=String(pick(n,['d','path'],''));
      if(parseEditablePath(d).length) out.push(Object.assign(base,{type:'path',d,arrow:!!(n.arrow||n.arrowEnd||n.markerEnd||n.arrowhead),arrowStart:!!(n.arrowStart||n.markerStart)}));
    }
    else if(type==='text' && String(pick(n,['text','content','label','value'],'')).trim()){
      const label=String(pick(n,['text','content','label','value'],'')).replace(/\r\n?/g,'\n').trim();
      // Native-resolution recognition already reports the intended text size.
      // Glyph bounds can be narrower/shorter than the font em; do not shrink it.
      const fontSize=clamp(pick(n,['fontSize','font_size','size'],18),6,Math.max(W,H));
      const align=n.anchor||n.textAlign;
      const anchor=['middle','center'].includes(align)?'middle':['end','right'].includes(align)?'end':'start';
      // Normalized scene text always stores the top-left of the layout box.
      // The bitmap recognition adapter supplies a horizontal alignment point.
      const anchored=textAnchorX!==null || (textX==='anchor' && n.left==null);
      const boxX=anchored ? x-(anchor==='middle'?w/2:anchor==='end'?w:0) : x;
      out.push(Object.assign(base,{
        type:'text',
        x:boxX,
        text:label,
        fill:cleanColor(pick(n,['fill','fillColor','color','textColor'],'#111827'),'#111827'),
        fontSize,
        fontFamily:pick(n,['fontFamily','font','family'],'Arial, Helvetica, sans-serif'),
        bold:!!(n.bold||n.fontWeight==='bold'||Number(n.fontWeight)>=600),
        italic:!!(n.italic||n.fontStyle==='italic'),
        anchor,
        baseline:n.baseline||'auto',
        rotation:clamp(pick(n,['rotation','angle','rotate'],0),-360,360),
        textPath:(()=>{const v=n.textPath;if(!v)return undefined;const spec=typeof v==='string'?{d:v}:v;
          return spec&&parseEditablePath(spec.d).length?{d:String(spec.d),...(spec.startOffset==null?{}:{startOffset:sceneNumber(spec.startOffset,0)})}:undefined;})()
      }));
    }
    else if(type==='image') out.push(Object.assign(base,{
      type:'image',
      href:String(pick(n,['href','src','url','image'],'')||'')
    }));
  });
  return {
    schema:'figureforge.scene.v4',
    regions:Array.isArray(raw.regions)?raw.regions:[],
    canvas:{width:W,height:H,w:W,h:H},
    nodes:out,
    counts:{
      total:out.length,
      text:out.filter(n=>n.type==='text').length,
      shapes:out.filter(n=>n.type!=='text'&&n.type!=='image').length,
      images:out.filter(n=>n.type==='image').length
    }
  };
}

function parseEditableSceneResponse(txt,W,H,options){
  const raw=recoverBitmapResponse(txt,'scene');
  const sources=extractEditableNodes(raw);
  const scene=materializeEditableScene({nodes:[],regions:raw.regions||[]},W,H);
  scene.recovery=raw.recovery;
  sources.forEach((node,index)=>{
    try{
      if(!node||typeof node!=='object'||Array.isArray(node))throw Error('Editable node must be an object');
      const parsed=materializeEditableScene({nodes:[{...node,id:node.id||'v'+index}]},W,H,options).nodes;
      if(node.hidden||node.visible===false||Number(node.opacity??1)<=0)throw Error('Invisible node excluded');
      parsed.forEach(n=>{if(Number(node.fillOpacity??1)<=0)n.fill='none';if(Number(node.strokeOpacity??1)<=0)n.stroke='none';});
      if(!parsed.length)throw Error('Unsupported or empty editable node');
      const ids=new Set(scene.nodes.map(n=>n.id));
      for(const n of parsed){
        const original=n.id;let suffix=1;
        while(ids.has(n.id))n.id=original+'-recovered-'+suffix++;
        ids.add(n.id);
        if(n.id!==original)(scene.recovery.repaired||(scene.recovery.repaired=[])).push({field:'nodes',index,reason:'Duplicate node ID renamed',originalId:original,id:n.id});
      }
      scene.nodes.push(...parsed);
    }catch(error){scene.recovery.rejected.push({field:'nodes',index,reason:String(error.message)});}
  });
  scene.counts={total:scene.nodes.length,text:scene.nodes.filter(n=>n.type==='text').length,images:scene.nodes.filter(n=>n.type==='image').length,shapes:scene.nodes.filter(n=>!['text','image'].includes(n.type)).length};
  scene.recognitionCounts={raw:sources.length,expanded:expandStructuredNodes(sources.filter(n=>n&&typeof n==='object')).length,parsed:scene.nodes.length,rejected:scene.recovery.rejected.length};
  return scene;
}

export { parseSvgScene, sceneToSvgString, parseEditableSceneResponse, editableScenePrompt, sceneToDrawio, sceneToVsdxFiles, zipStore, compareEditableRender, buildNativePptx };
