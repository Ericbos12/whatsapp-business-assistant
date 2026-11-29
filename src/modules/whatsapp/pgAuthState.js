/**
 * PostgreSQL-backed Baileys auth state adapter.
 * Stores creds and signal keys in the `baileys_auth_state` table using Baileys' BufferJSON
 * so WhatsApp sessions survive container restarts and redeploys in the cloud.
 */
async function usePostgresAuthState(pool, baileys, sessionId = 'default') {
  const { initAuthCreds, BufferJSON, proto } = baileys;

  const writeData = async (keyId, data) => {
    const serialized = JSON.stringify(data, BufferJSON.replacer);
    await pool.query(
      `INSERT INTO baileys_auth_state (session_id, key_id, value, updated_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (session_id, key_id) DO UPDATE SET
         value = EXCLUDED.value,
         updated_at = NOW()`,
      [sessionId, keyId, serialized]
    );
  };

  const readData = async (keyId) => {
    const res = await pool.query(
      'SELECT value FROM baileys_auth_state WHERE session_id = $1 AND key_id = $2',
      [sessionId, keyId]
    );
    if (!res.rows[0]) return null;
    return JSON.parse(res.rows[0].value, BufferJSON.reviver);
  };

  const removeData = async (keyId) => {
    await pool.query(
      'DELETE FROM baileys_auth_state WHERE session_id = $1 AND key_id = $2',
      [sessionId, keyId]
    );
  };

  const clearAll = async () => {
    await pool.query('DELETE FROM baileys_auth_state WHERE session_id = $1', [sessionId]);
  };

  const creds = (await readData('creds')) || initAuthCreds();

  return {
    state: {
      creds,
      keys: {
        get: async (type, ids) => {
          const data = {};
          await Promise.all(
            ids.map(async (id) => {
              let value = await readData(`${type}-${id}`);
              if (type === 'app-state-sync-key' && value && proto?.Message?.AppStateSyncKeyData) {
                value = proto.Message.AppStateSyncKeyData.fromObject(value);
              }
              data[id] = value;
            })
          );
          return data;
        },
        set: async (data) => {
          const tasks = [];
          for (const category of Object.keys(data)) {
            for (const id of Object.keys(data[category])) {
              const value = data[category][id];
              const keyId = `${category}-${id}`;
              tasks.push(value ? writeData(keyId, value) : removeData(keyId));
            }
          }
          await Promise.all(tasks);
        }
      }
    },
    saveCreds: () => writeData('creds', creds),
    clearAll
  };
}

module.exports = { usePostgresAuthState };
