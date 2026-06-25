import readline from 'readline';

let instance: readline.Interface | null = null;

export function getReadline(): readline.Interface {
  if (!instance) {
    instance = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: true,
    });
  }
  return instance;
}

export function closeReadline(): void {
  if (instance) {
    instance.close();
    instance = null;
  }
}