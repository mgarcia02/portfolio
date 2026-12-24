import posterUrl from '../assets/key-poster.webp'
import { $ } from '../lib/dom'

const FADE_MS = 300

/**
 * Still image of the signature key in its hero pose, for devices without a graphics card: it stands
 * in for the 3D scene until the visitor interacts. Captured from the scene itself, so it has to be
 * captured again whenever the key, its lighting or its hero pose change.
 */
export class KeyPoster {
  private readonly image = new Image()

  async show(): Promise<void> {
    this.image.src = posterUrl
    this.image.alt = ''
    this.image.className = 'key-poster'
    $('#slotHero').append(this.image)
    await this.image.decode()
  }

  hide(): void {
    this.image.classList.add('out')
    setTimeout(() => this.image.remove(), FADE_MS)
  }
}
