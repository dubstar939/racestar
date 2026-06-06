/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import express from "express";
import { createServer } from "http";
import { Server } from "socket.io";
import { createServer as createViteServer } from "vite";
import path from "path";

async function startServer() {
  const app = express();
  const httpServer = createServer(app);
  const io = new Server(httpServer, {
    cors: {
      origin: "*",
      methods: ["GET", "POST"]
    }
  });
  const PORT = 3000;

  // Shared Type definitions
  type Player = {
    id: string;
    x: number;
    y: number;
    angle: number;
    color: string;
    name: string;
    speed: number;
    laps: number;
    bestLapTime: number; // milliseconds, Infinity if none
    lastLapStart: number;
    nitro: number;
    drifting: boolean;
    isWinner: boolean;
    hitCooldown: number; // Time remaining in hit state
  };

  type PowerUp = {
    id: string;
    x: number;
    y: number;
    type: 'booster' | 'charge' | 'hyper';
    active: boolean;
    respawnTimer: number; // Ticks remaining
  };

  type Obstacle = {
    id: string;
    x: number;
    y: number;
    radius: number;
    type: 'plasma' | 'laser_gate';
    pulse: number;
  };

  type Room = {
    id: string;
    players: Record<string, Player>;
    status: 'waiting' | 'racing' | 'finished';
    hostId: string;
    powerUps: PowerUp[];
    obstacles: Obstacle[];
    winnerId: string | null;
    gameStartTime: number;
    tickInterval?: NodeJS.Timeout;
  };

  const rooms: Record<string, Room> = {};
  const socketRoomMap: Record<string, string> = {};

  const TRACK_WIDTH = 1200;
  const TRACK_HEIGHT = 850;

  // Power Ups Template Configuration (positioned perfectly on the stylized track)
  const POWERUPS_TEMPLATE = [
    { id: 'pw-1', x: 300, y: 500, type: 'booster' as const },
    { id: 'pw-2', x: 500, y: 100, type: 'charge' as const },
    { id: 'pw-3', x: 650, y: 100, type: 'hyper' as const },
    { id: 'pw-4', x: 750, y: 600, type: 'booster' as const },
    { id: 'pw-5', x: 880, y: 600, type: 'charge' as const },
    { id: 'pw-6', x: 1025, y: 150, type: 'hyper' as const },
    { id: 'pw-7', x: 1100, y: 450, type: 'booster' as const },
    { id: 'pw-8', x: 800, y: 750, type: 'charge' as const },
    { id: 'pw-9', x: 500, y: 750, type: 'booster' as const },
  ];

  // Moving Obstacles Configuration (oscillating across the tracks)
  const OBSTACLES_TEMPLATE = [
    { id: 'ob-1', x: 550, y: 100, radius: 18, type: 'plasma' as const, speed: 1.5, range: 40, axis: 'y' },
    { id: 'ob-2', x: 680, y: 400, radius: 18, type: 'plasma' as const, speed: 1.2, range: 35, axis: 'y' },
    { id: 'ob-3', x: 1100, y: 300, radius: 22, type: 'laser_gate' as const, speed: 0.8, range: 50, axis: 'x' },
    { id: 'ob-4', x: 1100, y: 600, radius: 22, type: 'laser_gate' as const, speed: 1.1, range: 50, axis: 'x' },
    { id: 'ob-5', x: 450, y: 750, radius: 18, type: 'plasma' as const, speed: 1.8, range: 40, axis: 'y' },
  ];

  const COLORS = [
    { name: 'Red', value: 'hsl(0, 95%, 60%)' },
    { name: 'Cyan', value: 'hsl(180, 95%, 55%)' },
    { name: 'Magenta', value: 'hsl(300, 95%, 60%)' },
    { name: 'Lime', value: 'hsl(120, 95%, 55%)' },
    { name: 'Yellow', value: 'hsl(50, 95%, 55%)' },
    { name: 'Orange', value: 'hsl(25, 95%, 55%)' },
    { name: 'Purple', value: 'hsl(270, 95%, 65%)' },
    { name: 'Blue', value: 'hsl(220, 95%, 60%)' },
  ];

  // Helper to generate room code
  const generateRoomCode = () => {
    return Math.random().toString(36).substring(2, 8).toUpperCase();
  };

  const createPlayer = (id: string, colorInfo: { name: string, value: string }): Player => ({
    id,
    x: 650 + (Math.random() * 40 - 20),
    y: 750 + (Math.random() * 20 - 10),
    angle: Math.PI,
    color: colorInfo.value,
    name: colorInfo.name,
    speed: 0,
    laps: 0,
    bestLapTime: Infinity,
    lastLapStart: Date.now(),
    nitro: 100,
    drifting: false,
    isWinner: false,
    hitCooldown: 0,
  });

  const stopGameLoop = (room: Room) => {
    if (room.tickInterval) {
      clearInterval(room.tickInterval);
      room.tickInterval = undefined;
    }
  };

  const startGameLoop = (roomId: string) => {
    const room = rooms[roomId];
    if (!room) return;

    // Reset loop
    stopGameLoop(room);

    // Initial power-ups and obstacles setup
    room.powerUps = POWERUPS_TEMPLATE.map(p => ({ ...p, active: true, respawnTimer: 0 }));
    room.obstacles = OBSTACLES_TEMPLATE.map(o => ({ ...o, pulse: 1 }));
    room.winnerId = null;
    room.gameStartTime = Date.now();

    // Reset player states for game start
    Object.keys(room.players).forEach((pId, idx) => {
      const p = room.players[pId];
      p.x = 650 + (idx * 30 - 15);
      p.y = 750 + (Math.random() * 10 - 5);
      p.angle = Math.PI;
      p.speed = 0;
      p.laps = 0;
      p.bestLapTime = Infinity;
      p.lastLapStart = Date.now();
      p.nitro = 100;
      p.drifting = false;
      p.isWinner = false;
      p.hitCooldown = 0;
    });

    // Authoritative loop running at 30Hz (approx 33ms)
    room.tickInterval = setInterval(() => {
      const elapsedSeconds = (Date.now() - room.gameStartTime) / 1000;

      // 1. Authoritatively update obstacles based on sinusoidal equations
      room.obstacles.forEach((ob, index) => {
        const config = OBSTACLES_TEMPLATE[index];
        const angle = elapsedSeconds * config.speed;
        
        if (config.axis === 'y') {
          ob.y = config.y + Math.sin(angle) * config.range;
        } else {
          ob.x = config.x + Math.sin(angle) * config.range;
        }
        
        ob.pulse = 1.0 + Math.sin(elapsedSeconds * 4) * 0.15;
      });

      // 2. Resolve power-up respawns
      room.powerUps.forEach(pw => {
        if (!pw.active) {
          pw.respawnTimer -= 1;
          if (pw.respawnTimer <= 0) {
            pw.active = true;
          }
        }
      });

      // 3. Proximity and collision check between players & objects
      Object.values(room.players).forEach(player => {
        if (player.hitCooldown > 0) {
          player.hitCooldown = Math.max(0, player.hitCooldown - 33); // reduce remaining hit penalty
        }

        // Active powerups collection
        room.powerUps.forEach(pw => {
          if (pw.active) {
            const dx = player.x - pw.x;
            const dy = player.y - pw.y;
            const distance = Math.sqrt(dx * dx + dy * dy);
            
            if (distance < 24) {  // Collided!
              pw.active = false;
              pw.respawnTimer = 150; // respawn in ~5 seconds (150 * 33ms)
              player.nitro = 100; // recharge nitro authoritatively!
              
              // Notify specific client to play particle explosion and give speed boost
              io.to(roomId).emit("powerUpCollectedEvent", { playerId: player.id, powerUpId: pw.id, type: pw.type });
            }
          }
        });

        // Obstacles collision check
        room.obstacles.forEach(ob => {
          const dx = player.x - ob.x;
          const dy = player.y - ob.y;
          const distance = Math.sqrt(dx * dx + dy * dy);

          if (distance < (ob.radius + 14) && player.hitCooldown <= 0) {
            // Player collided with cyber barrier!
            player.hitCooldown = 2000; // 2 seconds penalty/stun
            player.speed *= -0.4;      // bounce back
            player.nitro = Math.max(0, player.nitro - 30); // drain power
            
            // Notify specific client to perform spin sparks and glitch animations
            io.to(roomId).emit("obstacleHitEvent", { playerId: player.id, obstacleId: ob.id, x: ob.x, y: ob.y });
          }
        });
      });

      // 4. Check for Winner (Authoritative evaluation)
      const maxLaps = 3;
      Object.values(room.players).forEach(player => {
        if (player.laps >= maxLaps && !room.winnerId) {
          room.winnerId = player.id;
          player.isWinner = true;
          room.status = 'finished';
          
          stopGameLoop(room);
          io.to(roomId).emit("raceFinished", { winner: player, players: room.players });
        }
      });

      // 5. Broadcast complete authoritative game state payload
      if (room.status === 'racing') {
        const payload = {
          players: room.players,
          powerUps: room.powerUps,
          obstacles: room.obstacles,
          serverTime: Date.now(),
          winnerId: room.winnerId,
        };
        io.to(roomId).emit("gameStateUpdate", payload);
      }
    }, 33);
  };

  // Socket.io Logic
  io.on("connection", (socket) => {
    console.log(`Player connected on socket: ${socket.id}`);

    // Room Management
    socket.on("createRoom", () => {
      const roomId = generateRoomCode();
      const colorInfo = COLORS[0];
      const newPlayer = createPlayer(socket.id, colorInfo);
      
      rooms[roomId] = {
        id: roomId,
        players: { [socket.id]: newPlayer },
        status: 'waiting',
        hostId: socket.id,
        powerUps: [],
        obstacles: [],
        winnerId: null,
        gameStartTime: 0
      };
      
      socketRoomMap[socket.id] = roomId;
      socket.join(roomId);
      
      socket.emit("roomCreated", { roomId, players: rooms[roomId].players, isHost: true });
    });

    socket.on("joinRoom", ({ roomId }) => {
      const upperRoomId = roomId.toUpperCase();
      if (rooms[upperRoomId] && rooms[upperRoomId].status === 'waiting') {
        const room = rooms[upperRoomId];
        const usedColors = Object.values(room.players).map(p => p.name);
        
        // Find first unused color
        const availableColor = COLORS.find(c => !usedColors.includes(c.name)) || COLORS[Math.floor(Math.random() * COLORS.length)];
        
        const newPlayer = createPlayer(socket.id, availableColor);
        
        room.players[socket.id] = newPlayer;
        socketRoomMap[socket.id] = upperRoomId;
        socket.join(upperRoomId);
        
        // Notify the joiner with state
        socket.emit("roomJoined", { roomId: upperRoomId, players: room.players, isHost: false });
        
        // Notify others in room
        socket.to(upperRoomId).emit("playerJoinedRoom", newPlayer);
      } else {
        socket.emit("error", "Energy node not found, completed, or race already started.");
      }
    });

    socket.on("startGame", () => {
      const roomId = socketRoomMap[socket.id];
      if (roomId && rooms[roomId] && rooms[roomId].hostId === socket.id) {
        rooms[roomId].status = 'racing';
        
        // Fire up authoritative game loop and init states
        startGameLoop(roomId);
        
        // Notify room
        io.to(roomId).emit("gameStarted", rooms[roomId].players);
      }
    });

    // Lobby rematch functionality
    socket.on("rematch", () => {
      const roomId = socketRoomMap[socket.id];
      if (roomId && rooms[roomId] && rooms[roomId].hostId === socket.id) {
        rooms[roomId].status = 'waiting';
        rooms[roomId].winnerId = null;
        
        // Reset player statistics
        Object.values(rooms[roomId].players).forEach(p => {
          p.laps = 0;
          p.bestLapTime = Infinity;
          p.isWinner = false;
          p.hitCooldown = 0;
        });
        
        io.to(roomId).emit("rematchTriggered", rooms[roomId].players);
      }
    });

    // Game Events (Scoped to Room)
    socket.on("playerMovement", (movementData) => {
      const roomId = socketRoomMap[socket.id];
      if (roomId && rooms[roomId]) {
        const player = rooms[roomId].players[socket.id];
        if (player) {
          // Soft verification: only apply movements if player isn't full-stunned
          if (player.hitCooldown <= 0) {
            player.x = movementData.x;
            player.y = movementData.y;
            player.angle = movementData.angle;
            player.speed = movementData.speed;
            player.drifting = movementData.drifting;
          } else {
            // Apply reduced inertial drag from state
            player.x += Math.cos(player.angle) * player.speed;
            player.y += Math.sin(player.angle) * player.speed;
            player.speed *= 0.95;
            player.drifting = false;
          }
          
          player.nitro = movementData.nitro;
          
          // Relay immediately to other players for smooth client side movement prediction/lerping
          socket.to(roomId).emit("playerMoved", player);
        }
      }
    });

    socket.on("lapFinished", (lapTime) => {
      const roomId = socketRoomMap[socket.id];
      if (roomId && rooms[roomId]) {
        const player = rooms[roomId].players[socket.id];
        if (player) {
          player.laps += 1;
          if (lapTime < player.bestLapTime) {
            player.bestLapTime = lapTime;
          }
          player.lastLapStart = Date.now();
          io.to(roomId).emit("lapUpdate", { id: player.id, laps: player.laps, bestLapTime: player.bestLapTime });
        }
      }
    });

    socket.on("disconnect", () => {
      const roomId = socketRoomMap[socket.id];
      if (roomId && rooms[roomId]) {
        delete rooms[roomId].players[socket.id];
        delete socketRoomMap[socket.id];
        
        io.to(roomId).emit("playerDisconnected", socket.id);
        
        // If room is empty, clear loop and delete room
        if (Object.keys(rooms[roomId].players).length === 0) {
          stopGameLoop(rooms[roomId]);
          delete rooms[roomId];
        } else if (rooms[roomId].hostId === socket.id) {
          // Assign new host if host left
          const newHostId = Object.keys(rooms[roomId].players)[0];
          rooms[roomId].hostId = newHostId;
          io.to(roomId).emit("hostMigrated", newHostId);
        }
      }
    });
  });

  // Client static assets serving or bundling config
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    // Standard full-stack SPA fallback for container deployment
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on port ${PORT}`);
  });
}

startServer().catch(console.error);
