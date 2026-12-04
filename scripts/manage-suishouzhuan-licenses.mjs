import "dotenv/config";
import { ensureDatabaseSetup, prisma } from "../src/prisma.js";
import {
  generateSuiShouZhuanLicenses,
  listSuiShouZhuanLicenses,
  setSuiShouZhuanLicenseStatus,
} from "../src/suishouzhuan-license-service.js";

const [, , command = "list", ...rest] = process.argv;

function readFlag(name, fallback = undefined) {
  const prefix = `--${name}=`;
  const found = rest.find((arg) => arg.startsWith(prefix));
  return found ? found.slice(prefix.length) : fallback;
}

await ensureDatabaseSetup();

try {
  switch (command) {
    case "generate": {
      const count = Number(readFlag("count", rest[0] ?? "10"));
      const prefix = readFlag("prefix", "SSZ");
      const note = readFlag("note", null);
      const created = await generateSuiShouZhuanLicenses({ count, prefix, note });
      console.log(`Generated ${created.length} code(s):`);
      for (const item of created) {
        console.log(item.code);
      }
      break;
    }
    case "list": {
      const status = readFlag("status", "all");
      const data = await listSuiShouZhuanLicenses({ status });
      console.log("Stats:", data.stats);
      console.table(
        data.licenses.map((l) => ({
          code: l.code,
          status: l.status,
          machineId: l.rawMachineId ?? (l.machineId ? `${l.machineId.slice(0, 12)}...` : "-"),
          activatedAt: l.activatedAt ?? "-",
          note: l.note ?? "-",
        })),
      );
      break;
    }
    case "disable": {
      const code = rest[0];
      const updated = await setSuiShouZhuanLicenseStatus({ code, status: "disabled" });
      console.log("Disabled:", updated.code);
      break;
    }
    case "reset": {
      const code = rest[0];
      const updated = await setSuiShouZhuanLicenseStatus({ code, status: "available" });
      console.log("Reset to available:", updated.code);
      break;
    }
    default:
      console.log(`Usage:
  node scripts/manage-suishouzhuan-licenses.mjs generate --count=10 --prefix=SSZ --note=batch1
  node scripts/manage-suishouzhuan-licenses.mjs list [--status=all|available|activated|disabled]
  node scripts/manage-suishouzhuan-licenses.mjs disable <CODE>
  node scripts/manage-suishouzhuan-licenses.mjs reset <CODE>`);
  }
} finally {
  await prisma.$disconnect();
}
