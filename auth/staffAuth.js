const jwtLib = require("./jwt");
const refreshFamilies = require("../models/refreshFamilies");
const { loadUser } = require("../middleware/auth");
const { AuthError } = require("../utils/errors");

/**
 * Issue / rotate / revoke staff sessions.
 *
 * Access token:  short-lived JWT (15 min) in an httpOnly cookie.
 * Refresh token: opaque random string (7 days) in an httpOnly cookie, stored
 *                hashed in MongoDB, rotated on every use, with reuse detection
 *                that revokes the whole token family if an old token reappears.
 */
async function startStaffSession(res, user) {
    const refreshToken = jwtLib.randomToken();
    const family = await refreshFamilies.create({
        userId: user.id, role: user.role, tokenVersion: user.tokenVersion || 0,
        tokenHash: jwtLib.hashToken(refreshToken),
        expiresAt: new Date(Date.now() + jwtLib.REFRESH_TTL_MS)
    });
    const accessToken = jwtLib.signAccessToken({
        id: user.id,
        role: user.role,
        tokenVersion: user.tokenVersion || 0,
        familyId: family._id
    });

    jwtLib.setAccessCookie(res, accessToken);
    jwtLib.setRefreshCookie(res, refreshToken);
}

async function refreshStaffSession(req, res) {
    const presented = req.cookies ? req.cookies[jwtLib.COOKIES.refresh] : null;
    if (!presented) throw new AuthError("No refresh token");

    const presentedHash = jwtLib.hashToken(presented);
    const family = await refreshFamilies.findByHash(presentedHash);
    if (!family) throw new AuthError("Invalid refresh token");

    // A revoked token being presented again means it was stolen or replayed.
    if (family.revokedAt || family.currentHash !== presentedHash) {
        await refreshFamilies.revoke(family._id);
        throw new AuthError("Refresh token reuse detected");
    }

    if (family.expiresAt.getTime() <= Date.now()) {
        await refreshFamilies.revoke(family._id);
        throw new AuthError("Refresh token expired");
    }

    const user = await loadUser(family.role, String(family.userId));
    if (!user || (Number(user.tokenVersion) || 0) !== family.tokenVersion) {
        await refreshFamilies.revoke(family._id);
        throw new AuthError("Account no longer exists");
    }

    const nextToken = jwtLib.randomToken();
    const rotated = await refreshFamilies.rotate(family._id, presentedHash, jwtLib.hashToken(nextToken));
    if (!rotated) {
        await refreshFamilies.revoke(family._id);
        throw new AuthError("Refresh token already used");
    }

    jwtLib.setAccessCookie(
        res,
        jwtLib.signAccessToken({
            id: user._id,
            role: family.role,
            tokenVersion: user.tokenVersion || 0,
            familyId: family._id
        })
    );
    jwtLib.setRefreshCookie(res, nextToken, family.expiresAt.getTime() - Date.now());

    return { id: String(user._id), role: family.role, username: user.username };
}

async function endStaffSession(req, res) {
    const presented = req.cookies ? req.cookies[jwtLib.COOKIES.refresh] : null;
    if (presented) {
        const family = await refreshFamilies.findByHash(jwtLib.hashToken(presented));
        if (family) await refreshFamilies.revoke(family._id);
    }
    jwtLib.clearStaffCookies(res);
}

module.exports = {
    startStaffSession,
    refreshStaffSession,
    endStaffSession
};
