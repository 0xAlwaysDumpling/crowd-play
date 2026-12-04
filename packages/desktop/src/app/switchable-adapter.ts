/**
 * Forwards every Device_Adapter call to the adapter for the current Phone_Platform.
 * The holds, Policy_Engine, and Coordinator keep one reference to this object, so the
 * platform can change between rooms without rebuilding them (Requirement 15.10).
 */
import type {
  AdapterResult,
  CommandReceipt,
  DeviceAdapter,
  FrameSource,
  Observation,
  OwnerIdentity,
  OwnershipState,
  Point,
  SwipeInput,
} from "@phone-harness/adapter-contract";

export interface HealthReport {
  readonly bridge: boolean;
  readonly wda: boolean;
  readonly locked: boolean | null;
}

export type ManagedAdapter = DeviceAdapter & {
  health?: () => Promise<HealthReport>;
  shutdown?: () => Promise<void>;
};

export class SwitchableAdapter implements DeviceAdapter {
  private instance: ManagedAdapter | null = null;
  private readonly created = new Set<ManagedAdapter>();

  /** The adapter is created on first use, so an unused platform never starts. */
  constructor(private factory: () => ManagedAdapter) {}

  /** Switches to a new adapter. The caller ensures no room is running. */
  use(next: () => ManagedAdapter): void {
    this.factory = next;
    this.instance = null;
  }

  /**
   * Shuts the current adapter down, then switches. For a change on the same phone,
   * where the old and new adapters would otherwise both hold the phone's runner.
   */
  async replace(next: () => ManagedAdapter): Promise<void> {
    const old = this.instance;
    this.use(next);
    if (old) {
      await old.shutdown?.().catch(() => undefined);
      this.created.delete(old);
    }
  }

  active(): ManagedAdapter {
    if (!this.instance) {
      this.instance = this.factory();
      this.created.add(this.instance);
    }
    return this.instance;
  }

  private get current(): ManagedAdapter {
    return this.active();
  }

  health(): Promise<HealthReport> {
    return this.current.health ? this.current.health() : Promise.resolve({ bridge: true, wda: true, locked: null });
  }

  async shutdown(): Promise<void> {
    for (const a of this.created) await a.shutdown?.().catch(() => undefined);
  }

  observe(as: OwnerIdentity): Promise<AdapterResult<Observation>> {
    return this.current.observe(as);
  }
  frames(): Promise<AdapterResult<FrameSource>> {
    return this.current.frames();
  }
  tap(as: OwnerIdentity, point: Point): Promise<AdapterResult<CommandReceipt>> {
    return this.current.tap(as, point);
  }
  swipe(as: OwnerIdentity, input: SwipeInput): Promise<AdapterResult<CommandReceipt>> {
    return this.current.swipe(as, input);
  }
  text(as: OwnerIdentity, value: string): Promise<AdapterResult<CommandReceipt>> {
    return this.current.text(as, value);
  }
  acquireOwnership(owner: OwnerIdentity): Promise<AdapterResult<OwnershipState>> {
    return this.current.acquireOwnership(owner);
  }
  releaseOwnership(owner: OwnerIdentity): Promise<AdapterResult<OwnershipState>> {
    return this.current.releaseOwnership(owner);
  }
  getOwnership(): Promise<AdapterResult<OwnershipState>> {
    return this.current.getOwnership();
  }
  revokeOwnership(): Promise<AdapterResult<OwnershipState>> {
    return this.current.revokeOwnership();
  }
  getStopState(): Promise<AdapterResult<boolean>> {
    return this.current.getStopState();
  }
  setStopState(engaged: boolean): Promise<AdapterResult<boolean>> {
    return this.current.setStopState(engaged);
  }
}
