/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
*/

export type Player = {
  id: string;
  x: number;
  y: number;
  angle: number;
  color: string;
  name: string;
  speed: number;
  laps: number;
  bestLapTime: number;
  nitro: number;
  drifting: boolean;
  score?: number;
  isWinner?: boolean;
  hitCooldown?: number;
};

export type PowerUpType = 'booster' | 'charge' | 'hyper';

export type PowerUp = {
  id: string;
  x: number;
  y: number;
  type: PowerUpType;
  active: boolean;
  spinAngle: number;
};

export type Obstacle = {
  id: string;
  x: number;
  y: number;
  radius: number;
  type: 'plasma' | 'laser_gate';
  pulse: number;
};

export type GameStatePayload = {
  players: Record<string, Player>;
  powerUps: PowerUp[];
  obstacles: Obstacle[];
  serverTime: number;
  winnerId?: string | null;
};

