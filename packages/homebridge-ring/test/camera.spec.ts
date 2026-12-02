import { describe, expect, it, vi } from 'vitest'
import { Camera } from '../camera.ts'
import {
  emptyConfig,
  getCharacteristic,
  hap,
  initAccessory,
  mockRingCamera,
  expectSet,
} from './harness.ts'
import type { RingPlatformConfig } from '../config.ts'

describe('Camera', () => {
  it('light + siren Ring ↔ Homebridge without exercising RTP', async () => {
    const device = mockRingCamera(),
      { platformAccessory } = initAccessory(
        Camera,
        device,
        'Garage Cam',
        'camera-1',
        emptyConfig,
      ),
      light = getCharacteristic(
        platformAccessory,
        hap.Service.Lightbulb,
        hap.Characteristic.On,
      ),
      siren = getCharacteristic(
        platformAccessory,
        hap.Service.Switch,
        hap.Characteristic.On,
        'Siren',
      )

    expect(light.value).toBe(false)
    expect(siren.value).toBe(false)

    device.updateData({ led_status: 'on' })
    expect(light.value).toBe(true)

    device.updateData({ siren_status: { seconds_remaining: 30 } })
    expect(siren.value).toBe(true)

    await expectSet(light, false, device.setLight, false)

    await expectSet(siren, true, device.setSiren, true)
  })

  it('motion Observable updates MotionDetected', async () => {
    const device = mockRingCamera(),
      { platformAccessory, accessory } = initAccessory(
        Camera,
        device,
        'Garage Cam',
        'camera-2',
      ),
      motion = getCharacteristic(
        platformAccessory,
        hap.Service.MotionSensor,
        hap.Characteristic.MotionDetected,
      )
    expect(motion.value).toBe(false)

    // Avoid snapshot load hanging: patch cameraSource.loadSnapshot
    ;(accessory as any).cameraSource.loadSnapshot = vi.fn(() =>
      Promise.resolve(),
    )

    device.onMotionDetected.next(true)
    await vi.waitFor(() => expect(motion.value).toBe(true))
  })

  it('holds the light target for 30s so stale polls do not flip it back', async () => {
    vi.useFakeTimers()
    try {
      const device = mockRingCamera({ led_status: 'on' }),
        { platformAccessory } = initAccessory(
          Camera,
          device,
          'Garage Cam',
          'camera-3',
        ),
        light = getCharacteristic(
          platformAccessory,
          hap.Service.Lightbulb,
          hap.Characteristic.On,
        )

      await light.setValue(false)
      expect(device.setLight).toHaveBeenCalledWith(false)

      // Polled status still reports the old value before Ring catches up
      device.updateData({ led_status: 'on' })
      expect(light.value).toBe(false)

      await vi.advanceTimersByTimeAsync(29000)
      device.updateData({ led_status: 'on' })
      expect(light.value).toBe(false)

      await vi.advanceTimersByTimeAsync(1000)
      device.updateData({ led_status: 'on' })
      expect(light.value).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('GET returns the cached value and requests a fresh update', async () => {
    const device = mockRingCamera({ led_status: 'on' }),
      { platformAccessory } = initAccessory(
        Camera,
        device,
        'Garage Cam',
        'camera-4',
      ),
      light = getCharacteristic(
        platformAccessory,
        hap.Service.Lightbulb,
        hap.Characteristic.On,
      )

    expect(await light.handleGetRequest()).toBe(true)
    expect(device.requestUpdate).toHaveBeenCalledTimes(1)
  })

  it('waits for the event snapshot before sending motion by default', async () => {
    const device = mockRingCamera(),
      { platformAccessory, accessory } = initAccessory(
        Camera,
        device,
        'Garage Cam',
        'camera-5',
      ),
      motion = getCharacteristic(
        platformAccessory,
        hap.Service.MotionSensor,
        hap.Characteristic.MotionDetected,
      )
    let finishSnapshot = () => {}
    const loadSnapshot = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishSnapshot = resolve
        }),
    )
    ;(accessory as any).cameraSource.loadSnapshot = loadSnapshot

    device.onMotionDetected.next(true)
    await vi.waitFor(() => expect(loadSnapshot).toHaveBeenCalledTimes(1))
    expect(motion.value).toBe(false)

    finishSnapshot()
    await vi.waitFor(() => expect(motion.value).toBe(true))
  })

  it('sends motion without loading a snapshot when sendCameraEventsWithoutSnapshot is set', async () => {
    const device = mockRingCamera(),
      { platformAccessory, accessory } = initAccessory(
        Camera,
        device,
        'Garage Cam',
        'camera-6',
        { sendCameraEventsWithoutSnapshot: true } as RingPlatformConfig,
      ),
      motion = getCharacteristic(
        platformAccessory,
        hap.Service.MotionSensor,
        hap.Characteristic.MotionDetected,
      ),
      // never resolves, so the event can only arrive if the snapshot is skipped
      loadSnapshot = vi.fn(() => new Promise<void>(() => {}))
    ;(accessory as any).cameraSource.loadSnapshot = loadSnapshot

    device.onMotionDetected.next(true)
    await vi.waitFor(() => expect(motion.value).toBe(true))
    expect(loadSnapshot).not.toHaveBeenCalled()
  })

  it('sends doorbell presses without loading a snapshot when sendCameraEventsWithoutSnapshot is set', async () => {
    const device = { ...mockRingCamera(), isDoorbot: true },
      { platformAccessory, accessory } = initAccessory(
        Camera,
        device,
        'Front Door',
        'camera-7',
        {
          sendCameraEventsWithoutSnapshot: true,
          hideDoorbellSwitch: true,
        } as RingPlatformConfig,
      ),
      doorbellEvent = getCharacteristic(
        platformAccessory,
        hap.Service.Doorbell,
        hap.Characteristic.ProgrammableSwitchEvent,
      ),
      loadSnapshot = vi.fn(() => new Promise<void>(() => {})),
      onChange = vi.fn()
    ;(accessory as any).cameraSource.loadSnapshot = loadSnapshot
    doorbellEvent.on('change', onChange)

    device.onDoorbellPressed.next(null)
    await vi.waitFor(() =>
      expect(onChange).toHaveBeenCalledWith(
        expect.objectContaining({
          newValue: hap.Characteristic.ProgrammableSwitchEvent.SINGLE_PRESS,
        }),
      ),
    )
    expect(loadSnapshot).not.toHaveBeenCalled()
  })
})
