import { Browser, env } from "falsepaid";

const admin = new Browser(env.URL);
const login = { emailOrLdapLoginId: env.EMAIL, password: env.PASSWORD };
await admin.json("POST", "/rest/login", login);
export const webhookOnly = true;

export const start = ({ intent }) => intent(500);

export async function paid(id) {
  const { data } = await admin.json("GET", "/rest/executions?limit=50");
  for (const run of data.results) {
    const detail = await admin.json("GET", "/rest/executions/" + run.id);
    if (JSON.stringify(detail).includes(id)) return true;
  }
  return false;
}
