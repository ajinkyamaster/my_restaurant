const crypto = require("crypto");
const { ObjectId } = require("mongodb");
const { getDb } = require("../data/database");

const collection = () => getDb().collection("refreshFamilies");

async function create({ userId, role, tokenVersion, tokenHash, expiresAt }) {
    const family = {
        _id: crypto.randomUUID(), userId: new ObjectId(userId), role,
        tokenVersion, currentHash: tokenHash, usedHashes: [],
        expiresAt, revokedAt: null, createdAt: new Date()
    };
    await collection().insertOne(family);
    return family;
}

const findByHash = (hash) => collection().findOne({
    $or: [{ currentHash: hash }, { usedHashes: hash }]
});

const findActiveById = (id) => collection().findOne({
    _id: id, revokedAt: null, expiresAt: { $gt: new Date() }
});

// The current hash and the replay history change in the same document write.
// A replay can therefore always revoke the same family, even during rotation.
const rotate = (id, oldHash, newHash) => collection().findOneAndUpdate(
    { _id: id, currentHash: oldHash, revokedAt: null,
        expiresAt: { $gt: new Date() }, "usedHashes.9999": { $exists: false } },
    { $set: { currentHash: newHash }, $push: { usedHashes: oldHash } },
    { returnDocument: "after" }
);

const revoke = (id) => collection().updateOne(
    { _id: id, revokedAt: null }, { $set: { revokedAt: new Date() } }
);

module.exports = { create, findByHash, findActiveById, rotate, revoke };
