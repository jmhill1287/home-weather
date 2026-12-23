// Draws one decoded scan with WebGL: a single triangle strip in web mercator, with
// flat shading so each gate takes its data level from its provoking vertex, and a
// 256-entry color texture per scan. Sits under the basemap's place names.
import { useEffect, useRef } from 'react';
import type { CustomLayerInterface, Map as MlMap } from 'maplibre-gl';
import { distanceKm } from '../lib/geo';
import type { PickItem } from '../map/picks';
import { useWxMap } from '../map/WxMap';
import { levelColors, type Palette } from './colormaps';
import { valueAt } from './level3';
import type { Scan } from './source';

const VERTEX = `#version 300 es
uniform mat4 u_matrix;
in vec2 a_pos;
in float a_level;
flat out int v_level;
void main() {
  gl_Position = u_matrix * vec4(a_pos, 0.0, 1.0);
  v_level = int(a_level + 0.5);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D u_colors;
uniform float u_opacity;
flat in int v_level;
out vec4 fragColor;
void main() {
  vec4 c = texelFetch(u_colors, ivec2(v_level, 0), 0);
  if (c.a == 0.0) discard;
  // MapLibre blends premultiplied colors
  fragColor = vec4(c.rgb * c.a, c.a) * u_opacity;
}`;

interface GpuScan {
  vao: WebGLVertexArrayObject;
  buffers: WebGLBuffer[];
  texture: WebGLTexture;
  count: number;
  palette: Palette;
}

function compile(gl: WebGL2RenderingContext, type: number, source: string) {
  const shader = gl.createShader(type)!;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? 'shader error');
  return shader;
}

class RadarGl implements CustomLayerInterface {
  id = 'radar';
  type = 'custom' as const;
  renderingMode = '2d' as const;
  scan: Scan | null = null;
  palette: Palette | null = null;
  opacity = 0.85;
  private map: MlMap | null = null;
  private gl: WebGL2RenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private gpu = new Map<string, GpuScan>();

  onAdd(map: MlMap, gl: WebGL2RenderingContext) {
    this.map = map;
    this.gl = gl;
    const program = gl.createProgram()!;
    gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? 'link error');
    this.program = program;
  }

  private upload(scan: Scan, palette: Palette): GpuScan {
    const gl = this.gl!;
    const program = this.program!;
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const pos = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, pos);
    gl.bufferData(gl.ARRAY_BUFFER, scan.mesh.positions, gl.STATIC_DRAW);
    const aPos = gl.getAttribLocation(program, 'a_pos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
    const lev = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, lev);
    gl.bufferData(gl.ARRAY_BUFFER, scan.mesh.levels, gl.STATIC_DRAW);
    const aLevel = gl.getAttribLocation(program, 'a_level');
    gl.enableVertexAttribArray(aLevel);
    gl.vertexAttribPointer(aLevel, 1, gl.UNSIGNED_BYTE, false, 0, 0);
    gl.bindVertexArray(null);

    const texture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, levelColors(scan.l3, palette));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    return { vao, buffers: [pos, lev], texture, count: scan.mesh.count, palette };
  }

  /** drop GPU copies of scans that are no longer in the loop */
  keepOnly(keys: Set<string>) {
    const gl = this.gl;
    if (!gl) return;
    for (const [key, g] of this.gpu) {
      if (keys.has(key)) continue;
      gl.deleteVertexArray(g.vao);
      g.buffers.forEach((b) => gl.deleteBuffer(b));
      gl.deleteTexture(g.texture);
      this.gpu.delete(key);
    }
  }

  render(gl: WebGL2RenderingContext | WebGLRenderingContext, options: any) {
    const scan = this.scan;
    const palette = this.palette;
    if (!scan || !palette || !this.program) return;
    const gl2 = gl as WebGL2RenderingContext;
    let g = this.gpu.get(scan.key);
    if (!g || g.palette !== palette) {
      if (g) this.keepOnly(new Set([...this.gpu.keys()].filter((k) => k !== scan.key)));
      g = this.upload(scan, palette);
      this.gpu.set(scan.key, g);
    }
    gl2.useProgram(this.program);
    gl2.uniformMatrix4fv(gl2.getUniformLocation(this.program, 'u_matrix'), false, options.defaultProjectionData.mainMatrix);
    gl2.uniform1f(gl2.getUniformLocation(this.program, 'u_opacity'), this.opacity);
    gl2.activeTexture(gl2.TEXTURE0);
    gl2.bindTexture(gl2.TEXTURE_2D, g.texture);
    gl2.uniform1i(gl2.getUniformLocation(this.program, 'u_colors'), 0);
    gl2.enable(gl2.BLEND);
    gl2.blendFunc(gl2.ONE, gl2.ONE_MINUS_SRC_ALPHA);
    gl2.bindVertexArray(g.vao);
    gl2.drawArrays(gl2.TRIANGLE_STRIP, 0, g.count);
    gl2.bindVertexArray(null);
  }

  onRemove() {
    this.keepOnly(new Set());
    if (this.gl && this.program) this.gl.deleteProgram(this.program);
    this.program = null;
    this.map = null;
  }

  repaint() {
    this.map?.triggerRepaint();
  }
}

/** how far out a scan goes, in km */
const reach = (l3: Scan['l3']) => l3.firstGateKm + l3.nbins * l3.gateKm;

interface Props {
  scan: Scan | null;
  /** scans kept in the loop, so their GPU copies stay cached */
  loopKeys: string[];
  palette: Palette;
  visible: boolean;
  /** what the scan reads at a tapped point, `km` from the radar */
  describe: (value: number | null, rangeFolded: boolean, km: number) => PickItem | null;
  /** no echo at the point; or, for a popup already open, the scan is still loading or doesn't reach it */
  describeNone: (why: 'loading' | 'range' | 'echo', km: number) => PickItem;
}

export function RadarLayer({ scan, loopKeys, palette, visible, describe, describeNone }: Props) {
  const ctx = useWxMap();
  const layer = useRef<RadarGl | null>(null);
  const describeRef = useRef(describe);
  describeRef.current = describe;
  const describeNoneRef = useRef(describeNone);
  describeNoneRef.current = describeNone;

  useEffect(() => {
    if (!ctx) return;
    const gl = new RadarGl();
    layer.current = gl;
    ctx.map.addLayer(gl, ctx.labelLayer);
    const hidden = () => !ctx.map.getLayer('radar') || ctx.map.getLayoutProperty('radar', 'visibility') === 'none';
    const unregister = ctx.register('radar', {
      layerIds: ['radar'],
      pickAt: (lng, lat) => {
        const l3 = gl.scan?.l3;
        if (!l3 || hidden()) return null;
        const km = distanceKm(l3.lat, l3.lon, lat, lng);
        const v = valueAt(l3, lng, lat);
        if (v) return describeRef.current(v.value, v.rangeFolded, km);
        return km <= reach(l3) ? describeNoneRef.current('echo', km) : null;
      },
      noneAt: () => (hidden() ? null : describeNoneRef.current(gl.scan ? 'range' : 'loading', 0)),
    });
    return () => {
      unregister();
      if (ctx.map.getStyle() && ctx.map.getLayer('radar')) ctx.map.removeLayer('radar');
      layer.current = null;
    };
  }, [ctx]);

  useEffect(() => {
    const gl = layer.current;
    if (!gl) return;
    gl.scan = scan;
    gl.palette = palette;
    gl.keepOnly(new Set(loopKeys));
    gl.repaint();
    ctx?.refreshPopup();
  }, [ctx, scan, palette, loopKeys]);

  useEffect(() => {
    if (ctx?.map.getLayer('radar')) ctx.map.setLayoutProperty('radar', 'visibility', visible ? 'visible' : 'none');
    ctx?.refreshPopup();
  }, [ctx, visible]);

  return null;
}
