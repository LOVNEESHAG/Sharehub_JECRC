import path from "node:path";
import { fileURLToPath } from "node:url";
import { eq, sql } from "drizzle-orm";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { isSslDatabaseUrl, loadEnvFiles, resolveDirectDatabaseUrl } from "./index.js";
import { categories, communities, platformSettings, users } from "./schema.js";

loadEnvFiles();

const SEED_CATEGORIES = [
  { slug: "books-study", name: "Books & Study Material", allowedKinds: ["lend", "sell", "wanted", "lost", "found"], sortOrder: 1 },
  { slug: "electronics-gadgets", name: "Electronics & Gadgets", allowedKinds: ["lend", "sell", "wanted", "lost", "found"], sortOrder: 2 },
  { slug: "tools-equipment", name: "Tools & Equipment", allowedKinds: ["lend", "sell", "wanted"], sortOrder: 3 },
  { slug: "sports-fitness", name: "Sports & Fitness", allowedKinds: ["lend", "sell", "wanted", "lost", "found"], sortOrder: 4 },
  { slug: "hostel-home", name: "Hostel & Home Essentials", allowedKinds: ["lend", "sell", "wanted"], sortOrder: 5 },
  { slug: "cycles-mobility", name: "Cycles & Mobility", allowedKinds: ["lend", "sell", "wanted", "lost", "found"], sortOrder: 6 },
  { slug: "clothing-accessories", name: "Clothing & Accessories", allowedKinds: ["lend", "sell", "wanted", "lost", "found"], sortOrder: 7 },
  { slug: "ids-keys-docs", name: "IDs, Keys & Wallets", allowedKinds: ["lost", "found"], sortOrder: 8 },
  { slug: "other", name: "Other Items", allowedKinds: ["lend", "sell", "wanted", "lost", "found"], sortOrder: 99 },
] as const;

const SEED_COMMUNITIES = [
  { slug: "main-campus", name: "Main Campus", city: "Bengaluru", state: "Karnataka", pincode: "560001" },
  { slug: "indiranagar-bengaluru", name: "Indiranagar", city: "Bengaluru", state: "Karnataka", pincode: "560038" },
  { slug: "koramangala-bengaluru", name: "Koramangala", city: "Bengaluru", state: "Karnataka", pincode: "560034" },
  { slug: "powai-mumbai", name: "Powai", city: "Mumbai", state: "Maharashtra", pincode: "400076" },
  { slug: "hauz-khas-delhi", name: "Hauz Khas", city: "New Delhi", state: "Delhi", pincode: "110016" },
] as const;

const SEED_SETTINGS = [
  { key: "max_listings_per_user_day", value: 10, description: "Max new listings a user can create per day" },
  { key: "max_images_per_listing", value: 5, description: "Max uploaded images per listing" },
  { key: "max_claims_per_user_day", value: 3, description: "Max Lost & Found claims per user per day" },
  { key: "max_reports_per_user_day", value: 10, description: "Max user reports submitted per day" },
  { key: "borrow_pending_timeout_hours", value: 48, description: "Hours before unanswered borrow requests expire" },
  { key: "maintenance_mode", value: false, description: "Temporarily pause write operations for maintenance" },
  { key: "registrations_enabled", value: true, description: "Allow new user registrations" },
] as const;

export async function runSeed(
  connectionString: string,
  ssl: boolean,
  promoteAdminEmail?: string,
  promoteSuperAdminEmail?: string,
) {
  const pool = new Pool({
    connectionString,
    max: 1,
    ssl: ssl ? { rejectUnauthorized: true } : undefined,
  });

  try {
    const db = drizzle(pool);

    for (const cat of SEED_CATEGORIES) {
      await db
        .insert(categories)
        .values({
          slug: cat.slug,
          name: cat.name,
          allowedKinds: [...cat.allowedKinds],
          sortOrder: cat.sortOrder,
          isActive: true,
        })
        .onConflictDoUpdate({
          target: categories.slug,
          set: {
            name: sql`excluded.name`,
            allowedKinds: sql`excluded.allowed_kinds`,
            sortOrder: sql`excluded.sort_order`,
            isActive: true,
          },
        });
    }

    for (const comm of SEED_COMMUNITIES) {
      await db
        .insert(communities)
        .values({ ...comm, isActive: true })
        .onConflictDoUpdate({
          target: communities.slug,
          set: {
            name: sql`excluded.name`,
            city: sql`excluded.city`,
            state: sql`excluded.state`,
            pincode: sql`excluded.pincode`,
            isActive: true,
          },
        });
    }

    for (const s of SEED_SETTINGS) {
      await db
        .insert(platformSettings)
        .values({ key: s.key, value: s.value, description: s.description })
        .onConflictDoNothing({ target: platformSettings.key });
    }

    if (promoteAdminEmail) {
      const updated = await db
        .update(users)
        .set({ role: "admin" })
        .where(eq(users.email, promoteAdminEmail.trim().toLowerCase()))
        .returning({ id: users.id, email: users.email, role: users.role });

      if (updated.length === 0) {
        throw new Error(`No user found with email: ${promoteAdminEmail}`);
      }
      console.log(`Promoted user ${updated[0]?.id} to admin.`);
    }

    if (promoteSuperAdminEmail) {
      const updated = await db
        .update(users)
        .set({ role: "super_admin" })
        .where(eq(users.email, promoteSuperAdminEmail.trim().toLowerCase()))
        .returning({ id: users.id, email: users.email, role: users.role });

      if (updated.length === 0) {
        throw new Error(`No user found with email: ${promoteSuperAdminEmail}`);
      }
      console.log(`Promoted user ${updated[0]?.id} to super_admin.`);
    }

    console.log(
      `Seed complete: ${SEED_CATEGORIES.length} categories, ${SEED_COMMUNITIES.length} communities, ${SEED_SETTINGS.length} settings.`,
    );
  } finally {
    await pool.end();
  }
}

const isEntry =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntry) {
  const url = resolveDirectDatabaseUrl();
  if (!url) {
    console.error("Missing DATABASE_DIRECT_URL, DATABASE_URL_UNPOOLED, or DATABASE_URL");
    process.exit(1);
  }
  const flagIdx = process.argv.indexOf("--promote-admin");
  const adminEmail = flagIdx >= 0 ? process.argv[flagIdx + 1] : undefined;
  const saIdx = process.argv.indexOf("--promote-super-admin");
  const superAdminEmail = saIdx >= 0 ? process.argv[saIdx + 1] : undefined;
  if ((flagIdx >= 0 && !adminEmail) || (saIdx >= 0 && !superAdminEmail)) {
    console.error("--promote-admin / --promote-super-admin require an email argument");
    process.exit(1);
  }
  runSeed(url, isSslDatabaseUrl(url), adminEmail, superAdminEmail).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
