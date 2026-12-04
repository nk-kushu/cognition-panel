export type DesignPattern = Readonly<{ name: string; intent: string; useWhen: string; avoidWhen: string }>;

/**
 * What the architect knows about object-oriented design, as data rather than a prompt blob: the catalog can be listed,
 * tested and extended one entry at a time. `render()` is what goes into the prompt.
 */
export class PatternCatalog {
  constructor(
    private readonly patterns: readonly DesignPattern[],
    private readonly principles: readonly string[],
  ) {}

  static default(): PatternCatalog {
    return new PatternCatalog(PATTERNS, PRINCIPLES);
  }

  names(): string[] {
    return this.patterns.map((pattern) => pattern.name);
  }

  find(name: string): DesignPattern | undefined {
    return this.patterns.find((pattern) => pattern.name.toLowerCase() === name.trim().toLowerCase());
  }

  renderPrinciples(): string {
    return this.principles.map((line) => `- ${line}`).join("\n");
  }

  renderPatterns(): string {
    return this.patterns
      .map((pattern) => `- ${pattern.name}: ${pattern.intent} Use when ${pattern.useWhen} Avoid when ${pattern.avoidWhen}`)
      .join("\n");
  }
}

const PRINCIPLES: readonly string[] = [
  "Single Responsibility: a class has one reason to change. If its description needs the word \"and\", split it.",
  "Open/Closed: add behavior by adding a class behind an interface, not by editing a switch over types.",
  "Liskov Substitution: every implementation honors the full contract of its interface, including errors it throws.",
  "Interface Segregation: small role interfaces (3-5 methods) over one wide interface; a client sees only what it uses.",
  "Dependency Inversion: high-level policy depends on interfaces it owns; details (IO, clocks, randomness, HTTP) are injected.",
  "Composition over inheritance: inherit only for a true is-a with shared behavior (Template Method); otherwise hold a collaborator.",
  "Tell, don't ask: put behavior next to the data it uses (Information Expert); avoid getters that let callers decide.",
  "Law of Demeter: talk to your direct collaborators only; no `a.b().c().d()` chains through other objects.",
  "High cohesion, low coupling: every method uses most of the class's fields; classes know as little of each other as possible.",
  "Protected Variations: wrap what is likely to change (providers, formats, rules) behind a stable interface.",
  "Immutable value objects for identity-free data (Money, Range, Id); entities hold identity and enforce their invariants in methods.",
  "Make illegal states unrepresentable: validate in constructors or factories, so a built object is always valid.",
  "No god classes: at most about 7 public methods and 200 lines per class. No static mutable state and no hidden singletons.",
  "Errors are typed exceptions or result objects with meaning, never magic values or swallowed catches.",
  "Design for testing: every collaborator is an interface a test can fake by hand; no time, randomness or IO created inside a class.",
];

const PATTERNS: readonly DesignPattern[] = [
  { name: "Strategy", intent: "Interchangeable algorithms behind one interface, chosen at construction.", useWhen: "behavior varies by a rule, tariff, format or policy.", avoidWhen: "there is a single algorithm that will not vary." },
  { name: "Factory Method", intent: "A creator method returns a product behind an interface.", useWhen: "the concrete type depends on input or configuration.", avoidWhen: "a plain constructor call is enough." },
  { name: "Abstract Factory", intent: "Creates families of related objects without naming their classes.", useWhen: "several products must vary together.", avoidWhen: "there is only one product." },
  { name: "Builder", intent: "Step-by-step construction of a complex immutable object.", useWhen: "a constructor would take many optional parameters.", avoidWhen: "the object has two or three fields." },
  { name: "Adapter", intent: "Makes a foreign API fit the interface the domain owns.", useWhen: "wrapping a library, service or legacy class.", avoidWhen: "you control both sides and can align them." },
  { name: "Decorator", intent: "Adds behavior around an object with the same interface.", useWhen: "stacking caching, logging, retry or validation.", avoidWhen: "the added behavior must change the contract." },
  { name: "Facade", intent: "One simple entry point over a subsystem.", useWhen: "callers need a use case, not ten collaborators.", avoidWhen: "it would only forward calls." },
  { name: "Composite", intent: "Treats a tree of objects like one object.", useWhen: "parts and wholes share behavior (rules, menus, expressions).", avoidWhen: "there is no real hierarchy." },
  { name: "Proxy", intent: "A stand-in with the same interface controlling access.", useWhen: "lazy loading, access control or remote calls.", avoidWhen: "a decorator expresses it better." },
  { name: "Observer", intent: "Publishes events to subscribers without knowing them.", useWhen: "several parts react to a state change.", avoidWhen: "a direct call would do; hidden event chains are hard to follow." },
  { name: "Command", intent: "An action as an object that can be queued, logged or undone.", useWhen: "undo, retry, scheduling or auditing is needed.", avoidWhen: "a function call is enough." },
  { name: "State", intent: "An object changes behavior by swapping its state object.", useWhen: "behavior depends on a lifecycle with many transitions.", avoidWhen: "two states and one flag are enough." },
  { name: "Template Method", intent: "A base class fixes the algorithm; subclasses fill in steps.", useWhen: "several variants share the same sequence.", avoidWhen: "steps vary independently (use Strategy)." },
  { name: "Chain of Responsibility", intent: "A request passes along handlers until one handles it.", useWhen: "validation, routing or middleware pipelines.", avoidWhen: "exactly one handler is known." },
  { name: "Visitor", intent: "Adds operations to a stable class hierarchy without changing it.", useWhen: "many operations over a fixed set of node types.", avoidWhen: "the node types change often." },
  { name: "Mediator", intent: "Colleagues talk through a coordinator, not to each other.", useWhen: "many-to-many calls tangle a group of classes.", avoidWhen: "the coordinator would become a god class." },
  { name: "Repository", intent: "A collection-like interface over storage, owned by the domain.", useWhen: "the domain needs persistence without knowing the database.", avoidWhen: "there is no persistence." },
  { name: "Unit of Work", intent: "Tracks changes and commits them as one transaction.", useWhen: "several repositories must change atomically.", avoidWhen: "a single write is enough." },
  { name: "Specification", intent: "A business rule as a combinable object (and/or/not).", useWhen: "rules are reused for filtering and validation.", avoidWhen: "there is one simple condition." },
  { name: "Dependency Injection", intent: "Collaborators arrive through the constructor.", useWhen: "always, for anything with IO, time, randomness or a policy.", avoidWhen: "never skip it for those; a pure value object needs none." },
  { name: "Null Object", intent: "A do-nothing implementation instead of null checks.", useWhen: "an optional collaborator is common.", avoidWhen: "silently doing nothing would hide an error." },
  { name: "Result object", intent: "Success or failure returned as a typed value.", useWhen: "failure is an expected outcome, not an exception.", avoidWhen: "failure means a bug or a broken invariant." },
  { name: "Domain Event", intent: "A fact about what happened, as an immutable object.", useWhen: "other parts must react without being called.", avoidWhen: "only one caller cares." },
];
