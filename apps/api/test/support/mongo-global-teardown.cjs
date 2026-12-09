module.exports = async function globalTeardown() {
  if (globalThis.__BZ_MONGO_RS__) await globalThis.__BZ_MONGO_RS__.stop();
};
