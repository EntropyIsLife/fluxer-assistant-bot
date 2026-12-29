// Runs before every test. Dummy values, so tests work without a .env file and
// never use the real bot token or database.
process.env.FLUXER_BOT_TOKEN = "test-token";
process.env.DISCORD_BOT_TOKEN = "";
process.env.API_BASE_URL = "http://fluxer.invalid/api";
process.env.DATABASE_URL = "postgresql://test:test@db.invalid:5432/test";
process.env.COMMAND_PREFIX = "!";
process.env.INSTANCE_ID = "";
process.env.AI_BASE_URL = "http://ai.invalid/v1";
process.env.AI_API_KEY = "";
process.env.SEARCH_URL = "";
