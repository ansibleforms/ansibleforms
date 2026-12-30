import './load-env.js'; // load the .env file if not in production => must be the first import
// Node.js core modules
import path from "path";
import { fileURLToPath } from "url";
import fs from "fs";

// Third-party modules
import session from "cookie-session";
import cors from "cors";
import helmet from "helmet";
import swaggerUi from "swagger-ui-express";
import { jsonBody, urlencodedBody } from "./lib/bodyParsers.js";
import { applyTrustProxy } from "./lib/trustProxy.js";
import passport from "passport";

// App configuration and utilities
import Middleware from "./lib/middleware.js";
import { authRateLimit } from "./lib/authRateLimit.js";
import { cspDirectives } from "./lib/csp.js";
import { appVersion } from "./lib/version.js";
import { readinessHandlers } from "./lib/readiness.js";
import { requestContext } from "./lib/requestContext.js";
import { installFatalHandlers } from "./lib/fatal.js";
import { httpMetrics, metricsHandler, addScrapeGauge } from "./lib/metrics.js";
import { NODE_DEAD_SECONDS } from "./lib/nodes.js";
import mysql from "./models/db.model.js";
import { SCHEMA_MANIFEST } from "./models/schema.model.js";
import authConfig from "../config/auth.config.js";
import logger from "./lib/logger.js";
import appConfig from "../config/app.config.js";

// Authentication strategies
import auth_entraid from "./auth/auth_entraid.js";
import auth_oidc from "./auth/auth_oidc.js";
import "./auth/auth_basic.js";
import { API_STRATEGIES } from "./auth/auth_jwt.js";

// API route handlers
// V1 routes (DEPRECATED - not following REST standards)

// V2 routes (CURRENT - REST standards compliant)
import queryRoutesv2 from "./routes/v2/query.routes.js";
import expressionRoutesv2 from "./routes/v2/expression.routes.js";
import versionRoutes from "./routes/v2/version.routes.js";
import profileRoutesv2 from "./routes/v2/profile.routes.js";
import approvalDelegationRoutesv2 from "./routes/v2/approvalDelegation.routes.js";
import userRoutesv2 from "./routes/v2/user.routes.js";
import schemaRoutes from "./routes/v2/schema.routes.js";
import lockRoutes from "./routes/v2/lock.routes.js";
import loginRoutesv2 from "./routes/v2/login.routes.js";
import tokenRoutesv2 from "./routes/v2/token.routes.js";
import jobRoutesv2 from "./routes/v2/job.routes.js";
import ldapRoutes from "./routes/v2/ldap.routes.js";
import ldapDirectoryRoutes from "./routes/v2/ldapDirectory.routes.js";
import chatSettingsRoutes from "./routes/v2/chatSettings.routes.js";
import chatRoutes from "./chat/router.js";
import oauth2Routes from "./routes/v2/oauth2.routes.js";
import credentialRoutesv2 from "./routes/v2/credential.routes.js";
import secretStoreRoutesv2 from "./routes/v2/secretStore.routes.js";
import databaseRoutesv2 from "./routes/v2/database.routes.js";
import registryRoutesv2 from "./routes/v2/registry.routes.js";
import runnerRoutesv2 from "./routes/v2/runner.routes.js";
import { registerHandler } from "./runners/rteHub.js";
import notificationChannelRoutesv2 from "./routes/v2/notificationChannel.routes.js";
import syslogServerRoutesv2 from "./routes/v2/syslogServer.routes.js";
import traceCollectorRoutesv2 from "./routes/v2/traceCollector.routes.js";
import announcementRoutesv2 from "./routes/v2/announcement.routes.js";
import favouriteRoutesv2 from "./routes/v2/favourite.routes.js";
import labelRoutesv2 from "./routes/v2/label.routes.js";
import disclaimerRoutesv2, { disclaimerSettingsRouter, disclaimerVersionRouter, disclaimerAcceptanceRouter } from "./routes/v2/disclaimer.routes.js";
import eventsRoutesv2 from "./routes/v2/events.routes.js";
import knownhostsRoutes from "./routes/v2/knownhosts.routes.js";
import scheduleRoutes from "./routes/v2/schedule.routes.js";
import storedJobsRoutes from "./routes/v2/stored-jobs.routes.js";
import appRoutes, { linksRouter as appLinksRoutes } from "./routes/v2/app.routes.js";
import backupRoutes from "./routes/v2/backup.routes.js";
import groupRoutesv2 from "./routes/v2/group.routes.js";
import settingsRoutesv2 from "./routes/v2/settings.routes.js";
import healthRoutesv2 from "./routes/v2/health.routes.js";
import systemRoutesv2 from "./routes/v2/system.routes.js";
import observabilityRoutesv2 from "./routes/v2/observability.routes.js";
import auditRoutesv2 from "./routes/v2/audit.routes.js";
import approvalVoteRoutesv2 from "./routes/v2/approvalVote.routes.js";
import directoryRoutesv2 from "./routes/v2/directory.routes.js";
import auditMiddleware from "./lib/auditMiddleware.js";
import logoRoutesv2 from "./routes/v2/logo.routes.js";
import faviconRoutesv2 from "./routes/v2/favicon.routes.js";
import sshRoutesv2 from "./routes/v2/ssh.routes.js";
import logRoutesv2 from "./routes/v2/log.routes.js";
import repositoryRoutesv2 from "./routes/v2/repository.routes.js";
import configRoutesv2 from "./routes/v2/config.routes.js";
import configSeedRoutesv2 from "./routes/v2/configseed.routes.js";
import formsReposRoutes from "./routes/v2/forms-repos.routes.js";
import projectFilesRoutes from "./routes/v2/projectFiles.routes.js";
import eeImageRoutes from "./routes/v2/eeImage.routes.js";
import credentialTypeRoutes from "./routes/v2/credentialType.routes.js";
import mcpRoutes from "./mcp/router.js";

// __dirname and __filename setup for ES modules
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const swaggerDocumentV2 = JSON.parse(fs.readFileSync(path.join(__dirname, "swagger_v2.json"), "utf8"));
// the api docs carry the version of this build (build-info.json, else package.json) : the
// file itself has no release step that would keep a version in it up to date
swaggerDocumentV2.info.version = appVersion;

// a small custom middleware to check whether the user has access to routes

// start the app
const load = async (app) => {
  // the database and the worker's bootstrap come first (app-start.js)
  await auth_entraid.initialize(); // we wait for Entra ID to be ready
  await auth_oidc.initialize(); // we wait for the oidc to be ready

  // which address req.ip - and so every audit row - names : the connection's peer unless
  // TRUST_PROXY says which reverse proxies may report the client in X-Forwarded-For.
  // Set on this app, not on the one index.js wraps it in for BASE_URL : req.ip asks the app
  // handling the request, and with a base url that is still this one (see lib/trustProxy.js)
  applyTrustProxy(app);

  // the request's id, in the response and in every log line written while it is served
  // (lib/requestContext.js) : first, so everything after it is followed
  app.use(requestContext);
  // requests counted and timed for /api/v2/metrics (lib/metrics.js)
  app.use(httpMetrics);

  // security headers with helmet, the Content-Security-Policy included (lib/csp.js) : scripts
  // from the app only, no framing by another site. CONTENT_SECURITY_POLICY=0 sends it report
  // only : the browser says what it would block, and blocks nothing. Both are built once and
  // chosen per request, so the settings page switches it without a restart.
  const securityHeaders = (reportOnly) => helmet({
    contentSecurityPolicy: { useDefaults: false, directives: cspDirectives(), reportOnly },
    crossOriginEmbedderPolicy: false // allow embedding if needed
  });
  const enforcing = securityHeaders(false);
  const reporting = securityHeaders(true);
  app.use((req, res, next) => (appConfig.contentSecurityPolicy ? enforcing : reporting)(req, res, next));

  // passport : the session only carries an SSO login's state, nonce and PKCE verifier across the
  // round trip to the provider. Signed with the app's own secret - a constant known to all let
  // anybody forge it - http only, and not sent along on another site's requests.
  app.use(
    session({
      name: "af_session",
      secret: authConfig.secret,
      httpOnly: true,
      sameSite: "lax",
      maxAge: 15 * 60 * 1000,
    })
  );
  app.use(passport.initialize());
  app.use(passport.session());

  // register regenerate & save after the cookieSession middleware initialization
  app.use(function (request, response, next) {
    if (request.session && !request.session.regenerate) {
      request.session.regenerate = (cb) => {
        cb();
      };
    }
    if (request.session && !request.session.save) {
      request.session.save = (cb) => {
        cb();
      };
    }
    next();
  });

  // Body size caps. Generous defaults to accommodate large form designs and
  // job extravars; configurable via API_BODY_LIMIT_MB. File uploads have their
  // own limit (UPLOAD_MAX_GB) enforced by multer in upload.controller.js.
  // installed once ; the limit behind them is rebuilt when API_BODY_LIMIT_MB changes, so it
  // needs no restart (see lib/bodyParsers.js)
  app.use(jsonBody);
  app.use(urlencodedBody);

  // an uncaught exception (mysql2 throws one when the database goes away, a git child process
  // can too) exits the process to restart clean ; a rejection is logged (lib/fatal.js)
  installFatalHandlers("app");

  // using json web tokens as middleware
  // the jwtauthentication strategy from passport (/auth/auth.js)
  // is used as a middleware.  Every route will check the token for validity
  // the token, then the gate of a user who still has the default password : every
  // authenticated route mounts both. The token : AnsibleForms' own (jwt), else one of a JWT
  // authentication provider (external-jwt, #1619) ; neither : 401 (auth/auth_jwt.js API_STRATEGIES)
  const authobj = [passport.authenticate(API_STRATEGIES, { session: false }), Middleware.passwordChangeGate, Middleware.disclaimerGate];

  // api docs for v1 and v2
  // note : the swagger paths must include the base url (subpath hosting, issue #106)
  const swaggerOptions = {
    customSiteTitle: "Ansibleforms Swagger UI",
    customfavIcon: `${appConfig.baseUrl}/favicon.svg`,
    docExpansion: "none",
  };
  // v2 docs
  swaggerDocumentV2.basePath = `${appConfig.baseUrl}/api/v2`;
  app.use(`/api/v2/docs`, cors(), swaggerUi.serveFiles(swaggerDocumentV2, swaggerOptions), swaggerUi.setup(swaggerDocumentV2, swaggerOptions));

  // Audit every state-changing api request. Mounted BEFORE the route guards on
  // purpose : it only registers a res.on('finish') handler, which reads req.user
  // lazily once the response is known - so an authenticated actor is still
  // attributed, while a request refused by authobj or a permission guard is
  // recorded as 'denied' instead of vanishing before any model is reached.
  app.use(`/api`, auditMiddleware);

  // ========== V2 API Routes (CURRENT) ==========
  
  // api routes for querying
  app.use(`/api/v2/query`, cors(), authobj, Middleware.resourceScope, queryRoutesv2);
  app.use(`/api/v2/expression`, cors(), authobj, Middleware.resourceScope, expressionRoutesv2);

  // api route for version (no auth)
  app.use(`/api/v2/version`, cors(), versionRoutes);

  // liveness and readiness for a load balancer or kubernetes (no auth, lib/readiness.js) : ready
  // means the database answers and the schema is there
  const probes = readinessHandlers(mysql, SCHEMA_MANIFEST);
  app.get(`/api/v2/live`, probes.live);
  app.get(`/api/v2/ready`, probes.ready);

  // Prometheus metrics, with METRICS_TOKEN only (lib/metrics.js) : what the database says, read
  // at each scrape
  addScrapeGauge("af_jobs", "Jobs running or awaiting approval now", ["status"], async (g) => {
    const rows = await mysql.do("SELECT status, COUNT(*) AS n FROM AnsibleForms.`jobs` WHERE status IN ('running','approve') GROUP BY status");
    for (const st of ["running", "approve"]) g.set({ status: st }, Number(rows.find((r) => r.status === st)?.n || 0));
  });
  addScrapeGauge("af_jobs_ended_24h", "Jobs that ended in the last 24 hours, by status", ["status"], async (g) => {
    const rows = await mysql.do("SELECT status, COUNT(*) AS n FROM AnsibleForms.`jobs` WHERE `end` > NOW() - INTERVAL 1 DAY AND status NOT IN ('running','approve') GROUP BY status");
    for (const r of rows) g.set({ status: r.status }, Number(r.n));
  });
  addScrapeGauge("af_nodes", "The processes on the database, by role, alive or not", ["role", "alive"], async (g) => {
    const rows = await mysql.do("SELECT role, (last_seen > NOW() - INTERVAL ? SECOND) AS alive, COUNT(*) AS n FROM AnsibleForms.`nodes` GROUP BY role, alive", [NODE_DEAD_SECONDS]);
    for (const r of rows) g.set({ role: String(r.role || "unknown"), alive: r.alive ? "true" : "false" }, Number(r.n));
  });
  app.get(`/api/v2/metrics`, metricsHandler());

  // api route for profile
  app.use(`/api/v2/profile`, cors(), authobj, profileRoutesv2);

  // schema route : GET is public, POST guards itself (open only while the database
  // has no accounts to authenticate against, admin-only afterwards - see the routes)
  app.use(`/api/v2/schema`, cors(), schemaRoutes);

  // lock route
  app.use(`/api/v2/lock`, cors(), authobj, lockRoutes);

  // api routes for authorization
  // a ceiling per address before anything else (lib/authRateLimit.js) ; the account lockout
  // is lib/loginThrottle.js
  const authLimiter = authRateLimit();
  app.use(`/api/v2/auth`, cors(), authLimiter, loginRoutesv2);
  app.use(`/api/v2/token`, cors(), authLimiter, tokenRoutesv2);

  // api routes for the vue3 app
  // the header's own links : signed in only, before the public /api/v2/app
  app.use(`/api/v2/app/links`, cors(), authobj, appLinksRoutes);
  app.use(`/api/v2/app`, cors(), appRoutes);

  // api routes for admin management
  app.use(`/api/v2/job`, cors(), authobj, Middleware.resourceScope, jobRoutesv2);
  // what changes, as it changes (lib/liveEvents.js) : every signed-in user, names only
  app.use(`/api/v2/events`, cors(), authobj, eventsRoutesv2);
  app.use(`/api/v2/user`, cors(), authobj, Middleware.checkAccessMiddleware, userRoutesv2);
  app.use(`/api/v2/group`, cors(), authobj, Middleware.checkAccessMiddleware, groupRoutesv2);
  // Settings > Access > Delegations : every approval delegation
  app.use(`/api/v2/approvaldelegation`, cors(), authobj, Middleware.checkAccessMiddleware, approvalDelegationRoutesv2);
  app.use(`/api/v2/settings`, cors(), authobj, Middleware.checkAnySettingsMiddleware, settingsRoutesv2);
  // Observability > Overview : read with the settings, or with showObservability on its own
  app.use(`/api/v2/health`, cors(), authobj, Middleware.checkObservabilityMiddleware, healthRoutesv2);
  app.use(`/api/v2/system`, cors(), authobj, Middleware.checkObservabilityMiddleware, observabilityRoutesv2);
  // the app's own maintenance tasks and their runs (Jobs > System) : the admin settings, read only
  app.use(`/api/v2/system`, cors(), authobj, Middleware.checkSettingsMiddleware, systemRoutesv2);
  app.use(`/api/v2/audit`, cors(), authobj, Middleware.checkAuditMiddleware, auditRoutesv2);
  // the approval votes across jobs, kept after the jobs (models/approvalVote.model.js) : an audit trail
  app.use(`/api/v2/approval-votes`, cors(), authobj, Middleware.checkAuditMiddleware, approvalVoteRoutesv2);
  // the LDAP and SSO users and groups of Settings > Users and Groups (models/directoryUser.model.js)
  app.use(`/api/v2/directory`, cors(), authobj, Middleware.checkAccessMiddleware, directoryRoutesv2);
  // custom logo ; reading is public (header and login page), changing it is guarded in the routes
  app.use(`/api/v2/logo`, cors(), logoRoutesv2);
  // the website icon : the same rules as the logo (public to read, settings to change)
  app.use(`/api/v2/favicon`, cors(), faviconRoutesv2);
  app.use(`/api/v2/sshkey`, cors(), authobj, Middleware.checkConnectionsMiddleware, sshRoutesv2);
  app.use(`/api/v2/ldap`, cors(), authobj, Middleware.checkSettingsMiddleware, ldapRoutes);
  app.use(`/api/v2/ldapdirectory`, cors(), authobj, Middleware.checkSettingsMiddleware, ldapDirectoryRoutes);
  app.use(`/api/v2/chatsettings`, cors(), authobj, Middleware.checkConnectionsMiddleware, chatSettingsRoutes);
  app.use(`/api/v2/oauth2`, cors(), authobj, Middleware.checkSettingsMiddleware, oauth2Routes);
  app.use(`/api/v2/credential`, cors(), authobj, Middleware.checkConnectionsMiddleware, credentialRoutesv2);
  app.use(`/api/v2/secretstore`, cors(), authobj, Middleware.checkConnectionsMiddleware, secretStoreRoutesv2);
  // the databases forms query (Connections > Databases) : the credentials' role options, as the
  // credential each names
  app.use(`/api/v2/database`, cors(), authobj, Middleware.checkConnectionsMiddleware, databaseRoutesv2);
  // the container registries the EE images are pushed to and pulled from (Connections >
  // Registries) : the credentials' role options, as the credential each names
  app.use(`/api/v2/registry`, cors(), authobj, Middleware.checkConnectionsMiddleware, registryRoutesv2);
  app.use(`/api/v2/runner`, cors(), authobj, Middleware.checkConnectionsMiddleware, runnerRoutesv2);
  // an RTE's one registration call (runners/rteHub.js) : its token or a join token is the proof,
  // no user signs in ; limited per address as the sign-in is
  app.post(`/api/v2/rte/register`, cors(), authLimiter, jsonBody, registerHandler);
  app.use(`/api/v2/notificationchannel`, cors(), authobj, Middleware.checkConnectionsMiddleware, notificationChannelRoutesv2);
  // the syslog servers the server log and the audit entries go to (Connections > Syslog) : the
  // admin settings only. A server added receives the whole server log and every audit entry, more
  // than a connections-only user may read (the logs and the audit log have their own options).
  app.use(`/api/v2/syslogserver`, cors(), authobj, Middleware.checkSettingsMiddleware, syslogServerRoutesv2);
  // the collectors each job's trace is sent to (Connections > Tracing) : the admin settings only
  // too. A collector added receives what every job did, of any user.
  app.use(`/api/v2/tracecollector`, cors(), authobj, Middleware.checkSettingsMiddleware, traceCollectorRoutesv2);
  // Settings > Appearance > Announcements
  app.use(`/api/v2/announcement`, cors(), authobj, Middleware.checkAppearanceMiddleware, announcementRoutesv2);
  // the labels beside the header's logo (Appearance > Labels)
  app.use(`/api/v2/label`, cors(), authobj, Middleware.checkAppearanceMiddleware, labelRoutesv2);
  // the disclaimer : read and accepted by every signed-in user, edited and its acceptances read
  // in Settings > Access > Disclaimer
  app.use(`/api/v2/disclaimer`, cors(), authobj, disclaimerRoutesv2);
  app.use(`/api/v2/disclaimersettings`, cors(), authobj, Middleware.checkAccessMiddleware, disclaimerSettingsRouter);
  app.use(`/api/v2/disclaimerversion`, cors(), authobj, Middleware.checkAccessMiddleware, disclaimerVersionRouter);
  app.use(`/api/v2/disclaimeracceptance`, cors(), authobj, Middleware.checkAccessMiddleware, disclaimerAcceptanceRouter);
  app.use(`/api/v2/knownhosts`, cors(), authobj, Middleware.checkConnectionsMiddleware, knownhostsRoutes);
  // allowScheduledJobs for everything ; allowPlannedJobs only for creating a one-time run
  app.use(`/api/v2/schedule`, cors(), authobj, Middleware.checkScheduleOrPlannedJobsMiddleware, Middleware.resourceScope, scheduleRoutes);
  app.use(`/api/v2/stored-jobs`, cors(), authobj, Middleware.checkStoredJobsMiddleware, storedJobsRoutes);
  // the forms the signed-in user starred (the forms page's Favourites) : their own only
  app.use(`/api/v2/favourite`, cors(), authobj, favouriteRoutesv2);

  // backup/restore/list routes
  app.use(`/api/v2/backup`, cors(), authobj, backupRoutes);
  app.use(`/api/v2/log`, cors(), authobj, Middleware.checkLogsMiddleware, logRoutesv2);
  app.use(`/api/v2/repository`, cors(), authobj, Middleware.checkConnectionsMiddleware, repositoryRoutesv2);
  // forms repositories (issue #414) : designer users can push without settings access
  app.use(`/api/v2/forms-repos`, cors(), authobj, Middleware.checkDesignerMiddleware, formsReposRoutes);
  // the designer's playbooks and vars files (their folder, or their repository)
  app.use(`/api/v2/files`, cors(), authobj, Middleware.checkDesignerMiddleware, projectFilesRoutes);
  // the Designer's credential types (lib/credentialTypes.js)
  app.use(`/api/v2/credential-types`, cors(), authobj, Middleware.checkCredentialTypesMiddleware, credentialTypeRoutes);
  // the Designer's EE images (lib/eeImages.js)
  app.use(`/api/v2/ee-images`, cors(), authobj, Middleware.checkDesignerMiddleware, eeImageRoutes);
  // its path before 7.10.0, kept for the API's callers until 8.0
  app.use(`/api/v2/rte-images`, cors(), authobj, Middleware.checkDesignerMiddleware, eeImageRoutes);
  app.use(`/api/v2/config`, cors(), authobj, configRoutesv2);
  // separate mount from /config on purpose : the seed is not the forms configuration and
  // does not share its permissions - this one is settings admin, like the pages it rewrites
  app.use(`/api/v2/config-seed`, cors(), authobj, Middleware.checkSettingsMiddleware, configSeedRoutesv2);

  // An AI feature is always mounted, behind a gate that reads its switch per request :
  // turning it on or off from the settings takes effect at once (envSettings.js), no
  // restart. Off, the endpoint answers 404 as if it were not there.
  const featureOn = (key) => (req, res, next) => (appConfig[key] ? next() : res.status(404).json({ error: 'Not found' }));

  // MCP server for AI agents (ENABLE_MCP) : every tool runs as the authenticated user, whose
  // roles must allow the MCP server (allowMcp)
  app.use(`/api/v2/mcp`, featureOn('enableMcp'), cors(), authobj, Middleware.checkMcpMiddleware, Middleware.resourceScope, mcpRoutes);
  if (appConfig.enableMcp) logger.notice(`MCP endpoint enabled on ${appConfig.baseUrl}/api/v2/mcp`);

  // The chat assistant (ENABLE_CHAT) : the same form service as the MCP server, in
  // process, as the authenticated user ; the allowChat role option may switch it off
  app.use('/api/v2/chat', featureOn('enableChat'), cors(), authobj, Middleware.checkChatMiddleware, Middleware.resourceScope, chatRoutes);
  if (appConfig.enableChat) logger.notice("Chat assistant enabled on /api/v2/chat");

}


export default {
  load
}
