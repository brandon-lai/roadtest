import simConfig from '@roadtest/config/sim.json';

export * from './rng';
export * from './dmath';
export * from './hash';
export * from './physics';

export const STEP_HZ: number = simConfig.stepHz;
export const DT: number = 1 / simConfig.stepHz;
export const HASH_EVERY: number = simConfig.hashEvery;

/** Engine version recorded in every run log. Bump on any change that alters simulation results. */
export const ENGINE_VERSION = '0.1.0';
