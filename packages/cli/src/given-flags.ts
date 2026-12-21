import type { Command } from 'commander';

/** One flag the user typed: the long option (`--base-url`) or `<name>` for an argument, and what they gave it. */
export interface GivenFlag {
  flag: string;
  /** `true` for a switch (also a negated one, `--no-model`), the text for a value, the texts for a repeated option */
  value: string | true | readonly string[];
}

/** `cmd` and the commands above it, the nearest first. */
function chainOf(cmd: Command): Command[] {
  const chain: Command[] = [];
  for (let at: Command | null = cmd; at !== null; at = at.parent) chain.push(at);
  return chain;
}

/**
 * The flags of a command line that the user gave: the command's arguments, its own options and the global ones. An option whose
 * value is Commander's default (`--no-model` leaves `model: true`) is not given and is not listed. It must be called with the
 * command an action received, after the parse.
 */
export function givenFlags(cmd: Command): GivenFlag[] {
  const given: GivenFlag[] = [];
  cmd.registeredArguments.forEach((argument, index) => {
    const value: unknown = cmd.processedArgs[index];
    if (typeof value === 'string' || Array.isArray(value)) given.push({ flag: `<${argument.name()}>`, value: value as string | string[] });
  });
  for (const at of chainOf(cmd)) {
    for (const option of at.options) {
      const key = option.attributeName();
      if (at.getOptionValueSource(key) !== 'cli') continue;
      const value: unknown = at.getOptionValue(key);
      // `--compare <run>` and `--no-compare` share one value: it is `false` when the negated one was typed, and only that one is given
      if (option.negate !== (value === false)) continue;
      const isSwitch = option.isBoolean() || option.negate;
      given.push({ flag: option.long ?? option.flags, value: isSwitch ? true : (value as string | string[]) });
    }
  }
  return given;
}
