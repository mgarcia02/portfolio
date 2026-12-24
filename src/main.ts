import relpaMonogramUrl from './assets/relpa-monogram.svg'
import { isTooShortToPin, prefersReducedMotion, detectWebGL } from './config/env'
import { firstInteraction } from './input/firstInteraction'
import { initPointer, UI_SELECTOR } from './input/pointer'
import { $, closest } from './lib/dom'
import { nextTask } from './lib/schedule'
import { ScrollTrigger } from './motion/gsap'
import { initSmoothScroll, startSmoothScroll } from './motion/smoothScroll'
import { initTextReveal } from './motion/textReveal'
import type { KeyboardScene } from './scene/KeyboardScene'
import { SECTION, Timeline, isHolding, type ScrollState } from './scene/timeline'
import { ContactTyping } from './ui/contactTyping'
import { initCopyEmail } from './ui/copyEmail'
import { Cursor } from './ui/cursor'
import { initGrain } from './ui/grain'
import { KeyPoster } from './ui/keyPoster'
import { runLoader } from './ui/loader'
import { initMagneticButtons } from './ui/magnetic'
import { Marquee } from './ui/marquee'
import { initMenu } from './ui/menu'
import { ProjectsPanel } from './ui/projectsPanel'
import { ScrollHud } from './ui/scrollHud'
import { StackPanel } from './ui/stackPanel'

const FONT_TIMEOUT_MS = 2500
const LOGO_TIMEOUT_MS = 1500
const RESIZE_DEBOUNCE_MS = 150
/** Transition progress from which the keys count as settled on the contact message. */
const CONTACT_SETTLED = 0.985

const root = document.documentElement
const timeline = new Timeline()
let scene: KeyboardScene | null = null
let ui: Awaited<ReturnType<typeof setUpUi>> | null = null
let isReady = false
/** The scene stays idle while the loader covers it. */
let isSceneLive = false

// Pinned layouts need the 3D scene and enough height: otherwise the page stays a plain document.
const wasTooShort = isTooShortToPin()
const webGL = detectWebGL()
const has3D = webGL !== 'none' && !wasTooShort
/** Without a graphics card the scene is slow to start, so a still image stands in until it is needed. */
const poster = has3D && webGL === 'software' ? new KeyPoster() : null
root.classList.toggle('pinned', has3D)

if ('scrollRestoration' in history) history.scrollRestoration = 'manual'
window.scrollTo(0, 0)

runLoader(
  () => isReady,
  () => {
    if (scene) showScene()
    startSmoothScroll()
    ScrollTrigger.refresh()
    ui?.playHeroEntrance?.()
    scene?.playIntro()
    if (poster) void firstInteraction().then(replacePoster)
  },
)

function showScene(): void {
  isSceneLive = true
  root.classList.add('scene-live')
}

/** The loader is already on screen: set everything up in small steps, so the page never freezes. */
async function setUpUi() {
  await nextTask()
  initGrain()
  initPointer()
  initSmoothScroll()
  initMenu()
  initMagneticButtons()
  initCopyEmail()
  await nextTask()
  const playHeroEntrance = prefersReducedMotion ? null : initTextReveal()
  await nextTask()
  return {
    playHeroEntrance,
    hud: new ScrollHud(),
    marquee: new Marquee(),
    cursor: new Cursor(),
    projectsPanel: new ProjectsPanel(),
    stackPanel: new StackPanel(timeline, (key) => scene?.pressKey(key)),
    contactTyping: new ContactTyping((key, withFlash) => scene?.pressKey(key, withFlash)),
  }
}

const isAtContact = (state: ScrollState): boolean =>
  isHolding(state, SECTION.contact) ||
  (state.kind === 'transition' && state.to === SECTION.contact && state.progress > CONTACT_SETTLED)

function measure(): void {
  ui?.hud.measure()
  if (!scene) return
  const { width, height } = scene.resize()
  timeline.measure(width, height)
}

let lastTime = 0
function frame(now: number): void {
  requestAnimationFrame(frame)
  const time = now / 1000
  const dt = Math.min(0.05, time - lastTime || 0.016)
  lastTime = time
  if (!ui) return
  const { hud, marquee, cursor, projectsPanel, stackPanel, contactTyping } = ui
  const scrollY = window.scrollY

  hud.update(scrollY)
  marquee.update(scrollY, dt)
  cursor.update((scene?.hoveredKey ?? -1) > -1)
  if (!scene || !isSceneLive) return

  const state = timeline.stateAt(scrollY)
  projectsPanel.update(state)
  stackPanel.update(scrollY, time, state, scene.hoveredKey)
  contactTyping.setActive(isAtContact(state))
  scene.update({
    scrollY,
    time,
    dt,
    state,
    activeProject: projectsPanel.activeIndex,
    activeCategory: stackPanel.activeCategory,
    focusedKey: stackPanel.focusedKey,
  })
}

addEventListener('click', (event) => {
  if (!scene || closest(event.target, UI_SELECTOR)) return
  const ndcX = (event.clientX / window.innerWidth) * 2 - 1
  const ndcY = -(event.clientY / window.innerHeight) * 2 + 1
  const key = scene.pick(ndcX, ndcY)
  if (key < 0) return
  scene.pressKey(key, true)
  ui?.stackPanel.registerTap(key, performance.now() / 1000)
})

const withTimeout = (task: Promise<unknown>, ms: number): Promise<unknown> =>
  Promise.race([task, new Promise((resolve) => setTimeout(resolve, ms))]).catch(() => undefined)

/** Legends are drawn on canvas, so the font and the logo must be available beforehand. */
async function loadSceneAssets(): Promise<HTMLImageElement> {
  const logo = new Image()
  logo.src = relpaMonogramUrl
  await Promise.all([
    withTimeout(
      Promise.all([
        document.fonts.load('500 100px "DM Sans Variable"'),
        document.fonts.load('400 100px "DM Sans Variable"'),
      ]),
      FONT_TIMEOUT_MS,
    ),
    withTimeout(logo.decode(), LOGO_TIMEOUT_MS),
  ])
  return logo
}

async function createScene(logo: HTMLImageElement): Promise<void> {
  try {
    const { KeyboardScene } = await import('./scene/KeyboardScene')
    scene = await KeyboardScene.create($<HTMLCanvasElement>('#scene'), timeline, logo)
  } catch (error) {
    console.error(error)
    root.classList.remove('pinned')
  }
}

async function replacePoster(): Promise<void> {
  await createScene(await loadSceneAssets())
  // Also measures the slots; if the scene failed, it adapts the page to the plain layout.
  ScrollTrigger.refresh()
  if (!scene) return
  scene.skipIntro()
  showScene()
  // The scene is drawn on the next frame and visible on the one after.
  requestAnimationFrame(() => requestAnimationFrame(() => poster?.hide()))
}

async function boot(): Promise<void> {
  ui = await setUpUi()
  const logo = await loadSceneAssets()
  if (poster) await withTimeout(poster.show(), LOGO_TIMEOUT_MS)
  else if (has3D) await createScene(logo)
  measure()

  ScrollTrigger.addEventListener('refresh', measure)
  let resizeTimer = 0
  addEventListener('resize', () => {
    // Rotating a phone can cross the limit, and the page cannot switch layout mode live.
    if (webGL !== 'none' && isTooShortToPin() !== wasTooShort) location.reload()
    window.clearTimeout(resizeTimer)
    resizeTimer = window.setTimeout(() => ScrollTrigger.refresh(), RESIZE_DEBOUNCE_MS)
  })

  isReady = true
  requestAnimationFrame(frame)
}

void boot()
