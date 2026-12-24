export const prefersReducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches
export const hasFinePointer = matchMedia('(pointer: fine)').matches

/** Keep in sync with the `max-width` breakpoint used across the stylesheets. */
export const isCompactViewport = (): boolean => window.innerWidth <= 820

export function supportsWebGL(): boolean {
  try {
    const canvas = document.createElement('canvas')
    return Boolean(canvas.getContext('webgl2') ?? canvas.getContext('webgl'))
  } catch {
    return false
  }
}

/** True when WebGL runs on the processor because there is no usable graphics card. */
export function isSoftwareRendered(context: WebGLRenderingContext | WebGL2RenderingContext): boolean {
  const info = context.getExtension('WEBGL_debug_renderer_info')
  const name = info ? String(context.getParameter(info.UNMASKED_RENDERER_WEBGL)) : ''
  return /swiftshader|llvmpipe|software|basic render/i.test(name)
}

/** Landscape phones and the like: pinned sections need more height than this to fit their content. */
export const isTooShortToPin = (): boolean => window.innerHeight < 600
