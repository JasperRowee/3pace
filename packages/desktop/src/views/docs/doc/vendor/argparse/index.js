// SPDX-License-Identifier: MIT
// 3pace implementation of the `argparse` subset used by its only consumers in this workspace: the markdown-it and
// mammoth command-line binaries (3pace itself uses both libraries programmatically). Supported: ArgumentParser
// ({ prog, description, add_help, exit_on_error }), add_argument for positionals and -x / --long options
// (actions store / store_true / store_false / version / help; nargs "?"; default; choices; type "str" | "int" |
// "float" | function), add_mutually_exclusive_group / add_argument_group, parse_args, print_help, format_help.
"use strict";

var SUPPRESS = "==SUPPRESS==";

function ArgumentError(message) {
  var err = new Error(message);
  err.name = "ArgumentError";
  return err;
}

function convert(type, raw, name) {
  if (type === undefined || type === "str" || type === String) return raw;
  if (type === "int") {
    if (!/^[-+]?\d+$/.test(raw)) throw ArgumentError("argument " + name + ": invalid int value: '" + raw + "'");
    return parseInt(raw, 10);
  }
  if (type === "float") {
    var f = Number(raw);
    if (raw.trim() === "" || isNaN(f)) throw ArgumentError("argument " + name + ": invalid float value: '" + raw + "'");
    return f;
  }
  if (typeof type === "function") return type(raw);
  throw ArgumentError("unsupported type: " + String(type));
}

function ArgumentParser(options) {
  options = options || {};
  var self = this;
  this.prog = options.prog || (process.argv[1] ? require("path").basename(process.argv[1]) : "prog");
  this.description = options.description || "";
  this.exit_on_error = options.exit_on_error !== false;
  this._positionals = [];
  this._optionals = [];
  this._groups = [];
  if (options.add_help !== false) {
    this.add_argument("-h", "--help", { action: "help", help: "show this help message and exit" });
  }
  this.add_argument_group = function () {
    return { add_argument: function () { return self.add_argument.apply(self, arguments); } };
  };
  this.add_mutually_exclusive_group = function () {
    var group = [];
    self._groups.push(group);
    return {
      add_argument: function () {
        var action = self.add_argument.apply(self, arguments);
        group.push(action);
        return action;
      },
    };
  };
}

ArgumentParser.prototype.add_argument = function () {
  var args = Array.prototype.slice.call(arguments);
  var opts = args.length && typeof args[args.length - 1] === "object" ? args.pop() : {};
  var flags = args.map(String);
  if (!flags.length) throw ArgumentError("add_argument requires a name or flags");
  var positional = flags.length === 1 && flags[0].charAt(0) !== "-";
  var dest = opts.dest;
  if (!dest) {
    if (positional) dest = flags[0];
    else {
      var long = flags.filter(function (f) { return f.indexOf("--") === 0; })[0] || flags[0];
      dest = long.replace(/^-+/, "").replace(/-/g, "_");
    }
  }
  var action = opts.action || "store";
  var def = opts.default;
  if (def === undefined) def = action === "store_true" ? false : action === "store_false" ? true : null;
  var spec = {
    flags: flags, positional: positional, dest: dest, action: action, nargs: opts.nargs, default: def,
    choices: opts.choices, type: opts.type, help: opts.help || "", version: opts.version, required: opts.required,
  };
  (positional ? this._positionals : this._optionals).push(spec);
  return spec;
};

ArgumentParser.prototype.format_usage = function () {
  var parts = ["usage: " + this.prog];
  this._optionals.forEach(function (o) {
    parts.push("[" + o.flags[0] + (o.action === "store" ? " " + o.dest.toUpperCase() : "") + "]");
  });
  this._positionals.forEach(function (p) { parts.push(p.nargs === "?" ? "[" + p.dest + "]" : p.dest); });
  return parts.join(" ") + "\n";
};

ArgumentParser.prototype.format_help = function () {
  var out = this.format_usage();
  if (this.description) out += "\n" + this.description + "\n";
  if (this._positionals.length) {
    out += "\npositional arguments:\n";
    this._positionals.forEach(function (p) { out += "  " + p.dest + (p.help ? "  " + p.help : "") + "\n"; });
  }
  if (this._optionals.length) {
    out += "\noptional arguments:\n";
    this._optionals.forEach(function (o) { out += "  " + o.flags.join(", ") + (o.help ? "  " + o.help : "") + "\n"; });
  }
  return out;
};

ArgumentParser.prototype.print_help = function () {
  process.stdout.write(this.format_help());
};

ArgumentParser.prototype._fail = function (message) {
  if (!this.exit_on_error) throw ArgumentError(message);
  process.stderr.write(this.format_usage() + this.prog + ": error: " + message + "\n");
  process.exit(2);
};

ArgumentParser.prototype._store = function (ns, spec, raw, name) {
  if (spec.choices && spec.choices.indexOf(raw) < 0) {
    throw ArgumentError("argument " + name + ": invalid choice: '" + raw + "' (choose from " + spec.choices.map(function (c) { return "'" + c + "'"; }).join(", ") + ")");
  }
  ns[spec.dest] = convert(spec.type, raw, name);
};

ArgumentParser.prototype.parse_args = function (argv) {
  try {
    return this._parse(argv === undefined ? process.argv.slice(2) : argv);
  } catch (err) {
    if (err && err.name === "ArgumentError") return this._fail(err.message);
    throw err;
  }
};

ArgumentParser.prototype._parse = function (argv) {
  var self = this;
  var ns = {};
  var seen = [];
  this._optionals.forEach(function (o) { if (o.action !== "help" && o.action !== "version") ns[o.dest] = o.default; });
  this._positionals.forEach(function (p) { ns[p.dest] = p.default; });
  var findOpt = function (flag) {
    return self._optionals.filter(function (o) { return o.flags.indexOf(flag) >= 0; })[0];
  };
  var rest = [];
  var onlyPositionals = false;
  for (var i = 0; i < argv.length; i += 1) {
    var tok = String(argv[i]);
    if (onlyPositionals || tok === "-" || tok.charAt(0) !== "-") {
      rest.push(tok);
      continue;
    }
    if (tok === "--") {
      onlyPositionals = true;
      continue;
    }
    var eq = tok.indexOf("=");
    var flag = tok.indexOf("--") === 0 && eq > 0 ? tok.slice(0, eq) : tok;
    var inline = tok.indexOf("--") === 0 && eq > 0 ? tok.slice(eq + 1) : undefined;
    var spec = findOpt(flag);
    if (!spec) throw ArgumentError("unrecognized arguments: " + tok);
    seen.push(spec);
    if (spec.action === "help") {
      this.print_help();
      process.exit(0);
    }
    if (spec.action === "version") {
      process.stdout.write(String(spec.version) + "\n");
      process.exit(0);
    }
    if (spec.action === "store_true" || spec.action === "store_false") {
      if (inline !== undefined) throw ArgumentError("argument " + flag + ": ignored explicit argument '" + inline + "'");
      ns[spec.dest] = spec.action === "store_true";
      continue;
    }
    var value = inline;
    if (value === undefined) {
      if (i + 1 >= argv.length || (String(argv[i + 1]).charAt(0) === "-" && String(argv[i + 1]) !== "-")) {
        if (spec.nargs === "?") continue;
        throw ArgumentError("argument " + spec.flags.join("/") + ": expected one argument");
      }
      value = String(argv[++i]);
    }
    this._store(ns, spec, value, spec.flags.join("/"));
  }
  var missing = [];
  this._positionals.forEach(function (p) {
    if (rest.length) {
      seen.push(p);
      self._store(ns, p, rest.shift(), p.dest);
    } else if (p.nargs !== "?") missing.push(p.dest);
  });
  if (missing.length) throw ArgumentError("the following arguments are required: " + missing.join(", "));
  if (rest.length) throw ArgumentError("unrecognized arguments: " + rest.join(" "));
  this._optionals.forEach(function (o) {
    if (o.required && seen.indexOf(o) < 0) throw ArgumentError("the following arguments are required: " + o.flags.join("/"));
  });
  this._groups.forEach(function (group) {
    var used = group.filter(function (a) { return seen.indexOf(a) >= 0; });
    if (used.length > 1) {
      throw ArgumentError("argument " + (used[1].flags[0]) + ": not allowed with argument " + used[0].flags[0]);
    }
  });
  return ns;
};

function Namespace(values) {
  Object.assign(this, values || {});
}

module.exports = { ArgumentParser: ArgumentParser, ArgumentError: ArgumentError, Namespace: Namespace, SUPPRESS: SUPPRESS };
