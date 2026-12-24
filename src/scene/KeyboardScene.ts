import * as THREE from 'three'
import { hasFinePointer, isSoftwareRendered, prefersReducedMotion } from '../config/env'
import { KEYS, SIGNATURE_KEY, type Category } from '../content/keys'
import { PROJECT_LEGENDS } from '../content/projects'
import { pointer } from '../input/pointer'
import { clamp, easeInOutCubic, lerp, smoothstep } from '../lib/math'
import { nextTask, wait } from '../lib/schedule'
import { gsap } from '../motion/gsap'
import { CAMERA, KEY_BODY_COLORS, RELPA_BODY_COLOR } from './constants'
import { createHitGeometry, createKeyGeometry, createLegendGeometry } from './keycap'
import { LAYOUTS, type Pose } from './layouts'
import { LegendFactory } from './legends'
import { createDust, lightScene, linearColor } from './stage'
import { SECTION, isHolding, type ScrollState, type SectionIndex, type Timeline } from './timeline'

/** Share of a transition over which keys start one after another. */
const TRANSITION_STAGGER = 0.32
const LEGEND_SIZE = 0.68
/** After a scroll jump the key may never turn its back: swap the legend anyway after this long. */
const LEGEND_SWAP_TIMEOUT = 0.9
/** Pause between the legends drawn after the page opens, to keep the entrance smooth. */
const LEGEND_INTERVAL_MS = 60
const PRESS_DURATION_MS = 320
const PRESS_DOWN_MS = 70
/** Average frame time above which the render resolution steps down. */
const SLOW_FRAME_SECONDS = 1 / 28
/** Average frame time below which a lowered resolution may step back up. */
const FAST_FRAME_SECONDS = 1 / 50
/** Fast samples in a row needed before stepping back up. */
const FAST_SAMPLES_TO_RECOVER = 3
const FRAMES_PER_SAMPLE = 40
/** First frames after the loader hides stutter while things warm up, so they are not measured. */
const WARM_UP_SECONDS = 2
const MAX_PIXEL_RATIO = 2
const MIN_PIXEL_RATIO = 1
const PIXEL_RATIO_STEP = 0.25

interface Key {
  group: THREE.Group
  /** Never drawn: a simple hull for finding the key under the pointer. */
  hitArea: THREE.Mesh
  bodyMaterial: THREE.MeshStandardMaterial
  legendMaterial: THREE.MeshBasicMaterial
  stackLegend: THREE.Texture
  /** Missing until the legends that are not needed at first have been drawn. */
  messageLegend: THREE.Texture | null
  currentLegend: THREE.Texture
  pendingLegend: THREE.Texture | null
  pendingSince: number
  hover: number
  lift: number
  pressedAt: number
  flashedAt: number
}

export interface SceneFrame {
  scrollY: number
  time: number
  dt: number
  state: ScrollState
  activeProject: number
  activeCategory: Category
  /** Key raised from outside the canvas, by hovering its tag; -1 if none. */
  focusedKey: number
}

/** The one WebGL scene behind the page: twelve keycaps choreographed by the scroll timeline. */
export class KeyboardScene {
  hoveredKey = -1

  private readonly canvas: HTMLCanvasElement
  private readonly timeline: Timeline
  private readonly renderer: THREE.WebGLRenderer
  private readonly scene = new THREE.Scene()
  private readonly camera = new THREE.PerspectiveCamera(CAMERA.fov, 1, 0.1, 100)
  private readonly world = new THREE.Group()
  private readonly raycaster = new THREE.Raycaster()
  private readonly flash: THREE.PointLight
  private readonly dust: THREE.Points
  private readonly keys: Key[] = []
  private readonly projectLegends: THREE.Texture[] = []
  /** Legends of the last sections, drawn once the page is open so they do not delay it. */
  private drawRemainingLegends: (() => Promise<void>) | null = null
  private readonly signatureColor = linearColor(KEY_BODY_COLORS.accent)
  private readonly relpaColor = linearColor(RELPA_BODY_COLOR)
  private readonly intro = { scale: prefersReducedMotion ? 1 : 0, spin: prefersReducedMotion ? 1 : 0 }

  private readonly tmpQuaternion = new THREE.Quaternion()
  private readonly tmpVector = new THREE.Vector3()
  private readonly tmpNdc = new THREE.Vector2()

  /** Highest resolution still worth trying; lowered each time a resolution proves too slow. */
  private pixelRatioCeiling = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO)
  private pixelRatio = this.pixelRatioCeiling
  private firstFrameAt = -1
  private lastFrameAt = 0
  private sampledTime = 0
  private sampledFrames = 0
  private fastSamples = 0
  private justRaised = false

  private constructor(canvas: HTMLCanvasElement, timeline: Timeline) {
    this.canvas = canvas
    this.timeline = timeline
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    })
    // Without a graphics card, high resolutions are out of reach: do not even try them.
    if (isSoftwareRendered(this.renderer.getContext())) {
      this.pixelRatioCeiling = Math.min(this.pixelRatioCeiling, MIN_PIXEL_RATIO)
      this.pixelRatio = this.pixelRatioCeiling
    }
    this.renderer.setPixelRatio(this.pixelRatio)
    this.renderer.setClearColor(0x000000, 0)
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 1.08
    this.renderer.outputEncoding = THREE.sRGBEncoding

    this.camera.position.set(0, 0, CAMERA.z)
    this.flash = lightScene(this.scene, this.renderer)
    this.dust = createDust()
    this.scene.add(this.world, this.dust)
  }

  /** Builds the scene in small steps, yielding in between so the page stays responsive. */
  static async create(
    canvas: HTMLCanvasElement,
    timeline: Timeline,
    relpaLogo: HTMLImageElement,
  ): Promise<KeyboardScene> {
    const instance = new KeyboardScene(canvas, timeline)
    await nextTask()
    await instance.build(relpaLogo)
    return instance
  }

  private async build(relpaLogo: HTMLImageElement): Promise<void> {
    const legends = new LegendFactory(Math.min(8, this.renderer.capabilities.getMaxAnisotropy()))
    const upload = (texture: THREE.Texture): THREE.Texture => {
      this.renderer.initTexture(texture)
      return texture
    }

    const bodyGeometry = createKeyGeometry()
    const legendGeometry = createLegendGeometry(LEGEND_SIZE)
    const hitGeometry = createHitGeometry()
    for (const [index, definition] of KEYS.entries()) {
      const stackLegend = upload(
        index === SIGNATURE_KEY ? legends.signature(definition) : legends.skill(definition),
      )
      // The signature key must read as the UI accent: tone mapping and strong reflections would wash
      // its colour out, so it skips tone mapping and reflects less. Its albedo is calibrated for this.
      const isSignature = definition.color === 'accent'
      const bodyMaterial = new (isSignature ? THREE.MeshPhysicalMaterial : THREE.MeshStandardMaterial)({
        color: linearColor(KEY_BODY_COLORS[definition.color]),
        roughness: isSignature ? 0.5 : 0.52,
        toneMapped: !isSignature,
        metalness: 0,
        vertexColors: true,
        envMapIntensity: isSignature ? 0.45 : 0.95,
        emissive: linearColor('#9ccbff'),
        emissiveIntensity: 0,
      })
      if (bodyMaterial instanceof THREE.MeshPhysicalMaterial) bodyMaterial.reflectivity = 0.15
      // Printed flat, unlit: reflections in the dish would wash the text out, and the Relpa monogram
      // has to match the logo in the page exactly.
      const legendMaterial = new THREE.MeshBasicMaterial({
        map: stackLegend,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        toneMapped: false,
      })
      const body = new THREE.Mesh(bodyGeometry, bodyMaterial)
      const hitArea = new THREE.Mesh(hitGeometry)
      hitArea.visible = false
      hitArea.userData.key = index
      const legend = new THREE.Mesh(legendGeometry, legendMaterial)
      const group = new THREE.Group()
      group.add(body, legend, hitArea)
      this.world.add(group)

      this.keys.push({
        group,
        hitArea,
        bodyMaterial,
        legendMaterial,
        stackLegend,
        messageLegend: null,
        currentLegend: stackLegend,
        pendingLegend: null,
        pendingSince: 0,
        hover: 0,
        lift: 0,
        pressedAt: -9,
        flashedAt: -9,
      })
      await nextTask()
    }

    this.renderer.compile(this.scene, this.camera)
    await nextTask()

    this.drawRemainingLegends = async () => {
      for (const legend of PROJECT_LEGENDS) {
        await wait(LEGEND_INTERVAL_MS)
        const texture =
          legend.kind === 'relpa' ? legends.logo(relpaLogo) : legends.project(legend, KEYS[SIGNATURE_KEY])
        this.projectLegends.push(upload(texture))
      }
      for (const [index, definition] of KEYS.entries()) {
        await wait(LEGEND_INTERVAL_MS)
        this.keys[index].messageLegend = upload(legends.letter(definition))
      }
    }
  }

  resize(): { width: number; height: number } {
    const width = this.canvas.clientWidth
    const height = this.canvas.clientHeight
    this.renderer.setSize(width, height, false)
    this.camera.aspect = width / height
    this.camera.updateProjectionMatrix()
    return { width, height }
  }

  /** Signature key entrance: spins in and overshoots its size. */
  playIntro(): void {
    void this.drawRemainingLegends?.()
    if (prefersReducedMotion) return
    gsap.to(this.intro, { scale: 1, duration: 1.6, ease: 'back.out(1.8)', delay: 0.45 })
    gsap.to(this.intro, { spin: 1, duration: 2.2, ease: 'power3.out', delay: 0.45 })
  }

  /** For when the signature key was already on screen as an image: it takes over at once. */
  skipIntro(): void {
    void this.drawRemainingLegends?.()
    this.intro.scale = 1
    this.intro.spin = 1
  }

  pressKey(key: number, withFlash = false): void {
    const now = performance.now() / 1000
    this.keys[key].pressedAt = now
    if (withFlash) this.keys[key].flashedAt = now
  }

  /** Key under a viewport position, or -1. */
  pick(ndcX: number, ndcY: number): number {
    this.tmpNdc.set(ndcX, ndcY)
    this.raycaster.setFromCamera(this.tmpNdc, this.camera)
    const targets = this.keys.filter((key) => key.group.scale.x > 0.08).map((key) => key.hitArea)
    const hit = this.raycaster.intersectObjects(targets, false)[0]
    return hit ? (hit.object.userData.key as number) : -1
  }

  /**
   * Trades sharpness for smoothness on devices that cannot keep up. A resolution that proved too
   * slow is never tried again, but a device that runs comfortably below it steps back up to it.
   */
  private adaptResolution(time: number): void {
    if (this.firstFrameAt < 0) this.firstFrameAt = time
    const elapsed = time - this.lastFrameAt
    this.lastFrameAt = time
    if (time - this.firstFrameAt < WARM_UP_SECONDS) return
    if (elapsed > 0.25) return // Tab switch or similar: not a real frame time.
    this.sampledTime += elapsed
    this.sampledFrames++
    if (this.sampledFrames < FRAMES_PER_SAMPLE) return

    const average = this.sampledTime / this.sampledFrames
    this.sampledTime = 0
    this.sampledFrames = 0
    const floor = Math.min(MIN_PIXEL_RATIO, this.pixelRatioCeiling)

    const justRaised = this.justRaised
    this.justRaised = false

    if (average > SLOW_FRAME_SECONDS) {
      this.fastSamples = 0
      if (this.pixelRatio <= floor) return
      const lower = Math.max(floor, this.pixelRatio - PIXEL_RATIO_STEP)
      // Slow again right after stepping up: that resolution is out of reach for good.
      if (justRaised) this.pixelRatioCeiling = lower
      this.setPixelRatio(lower)
    } else if (average < FAST_FRAME_SECONDS && this.pixelRatio < this.pixelRatioCeiling) {
      if (++this.fastSamples < FAST_SAMPLES_TO_RECOVER) return
      this.fastSamples = 0
      this.justRaised = true
      this.setPixelRatio(Math.min(this.pixelRatioCeiling, this.pixelRatio + PIXEL_RATIO_STEP))
    } else {
      this.fastSamples = 0
    }
  }

  private setPixelRatio(ratio: number): void {
    this.pixelRatio = ratio
    this.renderer.setPixelRatio(ratio)
  }

  update(frame: SceneFrame): void {
    this.adaptResolution(frame.time)
    this.keys.forEach((key, index) => this.updateKey(key, index, frame))
    this.updateFlash(frame.time)

    if (!prefersReducedMotion) {
      this.world.rotation.x += (-pointer.ndcY * 0.08 - this.world.rotation.x) * 0.05
      this.world.rotation.y += (pointer.ndcX * 0.12 - this.world.rotation.y) * 0.05
      this.dust.position.y = frame.scrollY * 0.0016
      this.dust.rotation.y = frame.time * 0.012
    }

    const canHover = pointer.hasMoved && hasFinePointer && !document.hidden && !pointer.overUi
    this.hoveredKey = canHover ? this.pick(pointer.ndcX, pointer.ndcY) : -1

    this.renderer.render(this.scene, this.camera)
  }

  /** Target pose for a key and the section that decides its legend. */
  private resolvePose(index: number, { state, time }: SceneFrame): { pose: Pose; section: SectionIndex } {
    if (state.kind === 'hold') {
      const context = { slot: this.timeline.slot(state.section), progress: state.progress, time }
      return { pose: LAYOUTS[state.section](index, context), section: state.section }
    }

    const from = LAYOUTS[state.from](index, { slot: this.timeline.slot(state.from), progress: 1, time })
    const to = LAYOUTS[state.to](index, { slot: this.timeline.slot(state.to), progress: 0, time })
    const delay = index === SIGNATURE_KEY ? 0 : (index / (KEYS.length - 1)) * TRANSITION_STAGGER
    const linear = clamp((state.progress - delay) / (1 - TRANSITION_STAGGER))
    const eased = prefersReducedMotion ? Math.round(linear) : easeInOutCubic(linear)

    const pose = from.map((value, axis) => lerp(value, to[axis], eased)) as Pose
    if (!prefersReducedMotion) {
      const arc = Math.sin(Math.PI * eased)
      pose[2] += arc * 1.6 * (index === SIGNATURE_KEY ? 0.6 : 1)
      pose[5] += arc * 0.5 * (index % 2 ? 1 : -1)
    }
    return { pose, section: eased > 0.5 ? state.to : state.from }
  }

  private updateKey(key: Key, index: number, frame: SceneFrame): void {
    const { dt, time, focusedKey, activeCategory, state } = frame
    const { pose, section } = this.resolvePose(index, frame)
    const [x] = pose
    let [, y, z, rotX, rotY, rotZ, scale] = pose

    if (index === SIGNATURE_KEY) {
      scale *= this.intro.scale
      rotY += (1 - this.intro.spin) * Math.PI * -3
    }
    if (!prefersReducedMotion) {
      y += Math.sin(time * 0.9 + index * 1.3) * 0.045 * Math.min(1, scale * 1.5)
      rotX += Math.sin(time * 0.7 + index) * 0.035
      rotZ += Math.cos(time * 0.6 + index * 0.7) * 0.025
    }

    // In the stack section the keys of the active category rise and the rest sink.
    const inStack = isHolding(state, SECTION.stack) && !prefersReducedMotion
    const liftTarget = inStack ? (KEYS[index].category === activeCategory ? 1 : -0.45) : 0
    key.lift += (liftTarget - key.lift) * Math.min(1, dt * 7)
    z += key.lift * 0.3 * scale
    rotX += key.lift * 0.07
    scale *= 1 + key.lift * 0.05

    const isRaised = this.hoveredKey === index || focusedKey === index
    key.hover += ((isRaised ? 1 : 0) - key.hover) * Math.min(1, dt * 10)
    z += (key.hover * 0.35 - this.pressDepth(key, time) * 0.28) * scale
    scale *= 1 + key.hover * 0.05

    key.bodyMaterial.emissiveIntensity = Math.exp(-Math.max(0, time - key.flashedAt) * 5) * 0.6
    key.group.position.set(x, y, z)
    key.group.rotation.set(rotX, rotY, rotZ)
    key.group.scale.setScalar(Math.max(1e-4, scale))
    key.group.visible = scale > 0.003

    if (index === SIGNATURE_KEY) {
      const showsRelpa = section === SECTION.projects && PROJECT_LEGENDS[frame.activeProject].kind === 'relpa'
      key.bodyMaterial.color.lerp(showsRelpa ? this.relpaColor : this.signatureColor, Math.min(1, dt * 9))
    }
    this.updateLegend(key, this.legendFor(key, index, section, frame.activeProject), scale, time)
  }

  private pressDepth(key: Key, time: number): number {
    const elapsed = (time - key.pressedAt) * 1000
    if (elapsed < 0 || elapsed > PRESS_DURATION_MS) return 0
    return elapsed < PRESS_DOWN_MS
      ? elapsed / PRESS_DOWN_MS
      : 1 - smoothstep(PRESS_DOWN_MS, PRESS_DURATION_MS, elapsed)
  }

  private legendFor(key: Key, index: number, section: SectionIndex, activeProject: number): THREE.Texture {
    if (section <= SECTION.stack) return key.stackLegend
    if (index === SIGNATURE_KEY && section === SECTION.projects) {
      return this.projectLegends[activeProject] ?? key.currentLegend
    }
    return key.messageLegend ?? key.currentLegend
  }

  /** Swaps a legend only when nobody can see it happen: the key is facing away or tiny. */
  private updateLegend(key: Key, wanted: THREE.Texture, scale: number, time: number): void {
    if (wanted === key.currentLegend) return
    if (key.pendingLegend !== wanted) {
      key.pendingLegend = wanted
      key.pendingSince = time
    }
    key.group.getWorldQuaternion(this.tmpQuaternion)
    this.tmpVector.set(0, 0, 1).applyQuaternion(this.tmpQuaternion)
    const timedOut = time - key.pendingSince > LEGEND_SWAP_TIMEOUT
    if (this.tmpVector.z < 0.12 || scale < 0.06 || timedOut) {
      key.legendMaterial.map = wanted
      key.currentLegend = wanted
      if (timedOut && !prefersReducedMotion) key.flashedAt = time
    }
  }

  private updateFlash(time: number): void {
    const latest = this.keys.reduce((newest, key) => (key.flashedAt > newest.flashedAt ? key : newest))
    this.flash.position.copy(latest.group.position).add(this.tmpVector.set(0, 0.4, 1.4))
    this.flash.intensity = 5 * Math.exp(-Math.max(0, time - latest.flashedAt) * 4)
  }
}
