import { format } from "node:util";

export function redirectConsoleToStderr(): () => void {
  const { log, info, warn, debug, dir, table, count, timeEnd } = console;
  const write = (...values: unknown[]) => {
    process.stderr.write(format(...values) + "\n");
  };
  console.log = write;
  console.info = write;
  console.warn = write;
  console.debug = write;
  console.dir = (item: unknown) => write(item);
  console.table = (tabularData: unknown) => write(tabularData);
  console.count = (label?: string) => write(label ?? "default");
  console.timeEnd = (label?: string) => write(label ?? "default");
  return () => {
    console.log = log;
    console.info = info;
    console.warn = warn;
    console.debug = debug;
    console.dir = dir;
    console.table = table;
    console.count = count;
    console.timeEnd = timeEnd;
  };
}

export function flushStdout(): Promise<void> {
  return new Promise((resolve, reject) => {
    process.stdout.write("", (error) => (error ? reject(error) : resolve()));
  });
}
