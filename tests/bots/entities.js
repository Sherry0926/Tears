// M2c checks: remote player spawn, position/orientation sync, and despawn.
const { fail, makeBot, sleep, until } = require('./helper');
const port = Number(process.argv[2] || 25565);
setTimeout(() => fail('overall timeout'), 60000);

const spawned = (bot) => new Promise((resolve) => bot.once('spawn', resolve));
const angleDistance = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
const columns = (bot) => new Set(bot.world.getColumns().map((c) => `${c.chunkX},${c.chunkZ}`));

(async () => {
  const alice = makeBot('Alice', port);
  await spawned(alice);
  await alice.waitForChunksToLoad();

  const bob = makeBot('Bob', port);
  await spawned(bob);
  await until('Alice sees Bob as a world entity', () => alice.players.Bob?.entity);
  await until('Bob sees Alice as a world entity', () => bob.players.Alice?.entity);

  let remoteBob = alice.players.Bob.entity;
  const initialZ = remoteBob.position.z;
  if (Math.abs(initialZ - bob.entity.position.z) > 1) {
    fail(`initial entity position differs: Alice sees ${initialZ}, Bob is at ${bob.entity.position.z}`);
  }

  await bob.look(Math.PI, 0, true);
  bob.setControlState('forward', true);
  await until('Bob moves forward', () => bob.entity.position.z > 4, 12000);
  bob.setControlState('forward', false);
  await until('Alice receives Bob position sync', () => {
    remoteBob = alice.players.Bob?.entity;
    return remoteBob && remoteBob.position.z > initialZ + 2;
  });
  if (Math.abs(remoteBob.position.z - bob.entity.position.z) > 2) {
    fail(`position sync diverged: Alice sees ${remoteBob.position.z}, Bob is at ${bob.entity.position.z}`);
  }

  const previousYaw = remoteBob.yaw;
  await bob.look(1.2, 0.25, true);
  await until('Alice receives Bob rotation sync', () => {
    remoteBob = alice.players.Bob?.entity;
    return remoteBob && angleDistance(remoteBob.yaw, previousYaw) > 0.2;
  });
  console.log('spawn and movement sync ok:', remoteBob.position, 'yaw', remoteBob.yaw.toFixed(2));

  const entityId = remoteBob.id;
  bob.look(Math.PI, 0, true);
  bob.setControlState('forward', true);
  await until('Bob crosses beyond Alice view distance', () => bob.entity.position.z >= 81, 30000);
  bob.setControlState('forward', false);
  await until('Alice despawns Bob outside loaded chunks', () => !alice.entities[entityId]);

  await alice.look(Math.PI, 0, true);
  alice.setControlState('forward', true);
  await until('Alice moves into chunk z=1', () => alice.entity.position.z >= 17, 15000);
  alice.setControlState('forward', false);
  await until('Alice loads Bob chunk', () => columns(alice).has('0,5'));
  await until('Alice respawns Bob as he enters her view', () => alice.players.Bob?.entity);
  console.log('chunk-boundary despawn and respawn ok');
  bob.quit();
  await until('Alice sees Bob leave the player list', () => !alice.players.Bob);
  await until('Alice despawns Bob entity', () => !alice.entities[entityId]);
  console.log('despawn ok');

  alice.quit();
  await sleep(300);
  console.log('PASS');
  process.exit(0);
})().catch((e) => fail(e.stack || e));