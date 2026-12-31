import * as Joi from 'joi';

/** Production refuses the example secrets, which are public, and one secret for both kinds of token. */
const productionSecret = (...forbidden: unknown[]) =>
  Joi.string()
    .min(32)
    .required()
    .when('APP_ENV', {
      is: 'production',
      then: Joi.string()
        .invalid(...forbidden)
        .pattern(/^(your-super-secret|test)/, { invert: true, name: 'example secret' }),
    });

export const validationSchema = Joi.object({
  // Application
  APP_PORT: Joi.number().default(3030),
  APP_WORKERS: Joi.number().integer().min(1).max(64).default(1),
  APP_ENV: Joi.string()
    .valid('development', 'production', 'test')
    .default(() => (process.env.NODE_ENV === 'production' ? 'production' : 'development')),
  APP_CORS_ORIGIN: Joi.string().default('http://localhost:3040,http://localhost:3000'),

  // Database
  DB_HOST: Joi.string().required(),
  DB_PORT: Joi.number().default(5432),
  DB_USER: Joi.string().required(),
  DB_PASSWORD: Joi.string().required(),
  DB_NAME: Joi.string().required(),
  DB_SSL: Joi.boolean().default(false),
  /** Connections per API process. Processes x this value must stay below max_connections of PostgreSQL. */
  DB_POOL_MAX: Joi.number().integer().min(2).default(20),

  // Redis
  REDIS_HOST: Joi.string().required(),
  REDIS_PORT: Joi.number().default(6379),
  REDIS_PASSWORD: Joi.string().allow('').optional(),

  // JWT
  JWT_SECRET: productionSecret(),
  JWT_EXPIRES_IN: Joi.string().default('1h'),
  JWT_REFRESH_SECRET: productionSecret(Joi.ref('JWT_SECRET')),
  JWT_REFRESH_EXPIRES_IN: Joi.string().default('7d'),

  // Rate limiting
  THROTTLE_TTL: Joi.number().default(60),
  THROTTLE_LIMIT: Joi.number().default(100),

  // Second factor of administrators. The key encrypts the secrets: openssl rand -hex 32
  TWO_FACTOR_KEY: Joi.string()
    .hex()
    .length(64)
    .empty('')
    .when('TWO_FACTOR_REQUIRED', { is: 'true', then: Joi.required() }),
  TWO_FACTOR_REQUIRED: Joi.string().valid('true', 'false').empty('').default('false'),

  /** true: plans, trial extensions and the commercial status come only from a signed licence. */
  LICENSE_REQUIRED: Joi.string().valid('true', 'false').empty('').default('false'),

  // Mobile PIN
  MOBILE_PIN_EXPIRES_IN: Joi.string()
    .pattern(/^\d+[smhd]$/)
    .default('12h'),
});
