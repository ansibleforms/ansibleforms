// The external-jwt strategy (#1619) : a bearer token signed by an identity provider the admin
// trusts (an SSO provider of type JWT Authentication), checked and resolved to its user by
// lib/externalJwt.js. Chained after AnsibleForms' own jwt strategy (auth/auth_jwt.js
// API_STRATEGIES) : passport tries jwt first, and only a request it failed comes here. A token of
// AnsibleForms (HS256, our issuer) that jwt failed - expired, revoked - is failed here too, never
// tried against a provider (lib/externalJwt.js externalCandidate).
//
// A token refused here fails the strategy without a challenge : with jwt failed too, passport
// answers 401 Unauthorized, as it did with jwt alone.
import passport from 'passport';
import { ExtractJwt as ExtractJWT } from 'passport-jwt';
import logger from '../lib/logger.js';
import { authenticateExternal } from '../lib/externalJwt.js';

// the strategy's name, as passport.authenticate names it
export const EXTERNAL_JWT_STRATEGY = 'external-jwt';

// the bearer token of the Authorization header, read as the jwt strategy reads it
const bearerOf = ExtractJWT.fromAuthHeaderAsBearerToken();

/**
 * A passport strategy that accepts the bearer tokens of the JWT authentication providers.
 */
class ExternalJwtStrategy extends passport.Strategy {
  /**
   * Makes the strategy, named external-jwt.
   */
  constructor() {
    super();
    this.name = EXTERNAL_JWT_STRATEGY;
  }

  /**
   * Authenticates a request : its bearer token verified and resolved to its user, put on req.user
   * (success) ; else failed (401 once every strategy of the chain failed).
   *
   * Args:
   *   req (object): the request.
   */
  authenticate(req) {
    const token = bearerOf(req);
    if (!token) return this.fail();
    authenticateExternal(token)
      .then((user) => (user ? this.success(user) : this.fail()))
      .catch((err) => {
        // an unexpected failure (the database, the configuration) : refused, said, never a 500
        // that would tell a caller more than a 401
        logger.warning(`External bearer token could not be checked: ${err?.message || err}`);
        this.fail();
      });
  }
}

passport.use(new ExternalJwtStrategy());

export default ExternalJwtStrategy;
