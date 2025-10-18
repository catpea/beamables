import Aestus from "aestus";

class Collections {
  #disposables = new Set();
  collect(...input) {
    input.flat(Infinity).forEach((disposable) => this.#disposables.add(disposable.dispose ? disposable : { dispose: disposable }));
  }
  dispose() {
    this.#disposables.forEach((disposable) => disposable.dispose());
    this.#disposables.clear(); // execute and clear disposables
  }
}

class Subscriptions extends Collections {
  #subscribers = new Set();
  subscribe(subscriber) {
    this.#subscribers.add(subscriber);
    return () => this.#subscribers.delete(subscriber); // IMPORTANT FEATURE: return unsubscribe function, execute this to stop getting notifications.
  }
  notify(value) {
    for (const subscriber of this.#subscribers) subscriber(value);
  }
  dispose() {
    super.dispose();
    this.#subscribers.clear();
  }
}

export default class Pulse extends Subscriptions {
  #value;
  constructor(value) {
    super();
    this.#value = value;
  }
  get() {
    return this.#value;
  }
  set(newValue) {
    if (Object.is(newValue, this.#value)) return;
    this.#value = newValue;
    this.notify(this.#value);
  }
  subscribe(subscriber) {
    const hasValue = this.#value !== null && this.#value !== undefined;
    if (hasValue) subscriber(this.#value);
    return super.subscribe(subscriber);
  }
  dispose() {
    super.dispose();
  }
}

export class Disposal {
  name = "root";
  parent;
  #resources = new Set();
  children = new Map(); // name -> ManagedResourceScope

  constructor(name) {
    this.name = name;
  }

  get path() {
    const segments = [];
    let current = this;
    while (current.parent) {
      segments.unshift(current.name);
      current = current.parent;
    }
    return "/" + segments.join("/");
  }

  get size() {
    return this.#resources.size;
  }

  add(resource) {
    this.#resources.add(resource);
  }

  dispose() {
    this.#disposeChildren(); // children first
    this.#disposeResources(); // local, reversed, last
  }

  #disposeChildren() {
    for (const child of this.children.values()) {
      child.dispose();
    }
    this.children.clear();
  }

  #disposeResources() {
    // Convert Set to Array and reverse for LIFO disposal
    const resources = Array.from(this.#resources).reverse();
    for (const resource of resources) {
      resource[Symbol.dispose]?.() ?? resource();
    }
    this.#resources.clear();
  }

  lookup(segments) {
    return segments
      .split("/")
      .filter((o) => o)
      .reduce((managedResourceScope, scopeName) => managedResourceScope.children.get(scopeName), this);
  }

  scope(name) {
    if (!this.children.has(name)) {
      const child = new Disposal(name);
      child.parent = this;
      this.children.set(name, child);
    }
    return this.children.get(name);
  }
}

class Service {
  after;
  constructor(signal, options) {
    this.signal = signal;
    this.options = options;
    this.init();
  }
  // Sub classing
  init() {}
  start() {}
  stop() {}
}

class IdentityService extends Service {
  init() {
    this.signal.id = Aestus.long(32);
    this.signal.name = "unnamed";
    this.signal.domainName = "global";
    this.signal.storageSeparator = "--";
  }
}

class LocalStorageServiceWebSocketsService extends Service {
}
class LocalStorageService extends Service {
  after = IdentityService;

  init() {
    this.signal.localStorageId = this.signal.domainName + this.signal.storageSeparator + this.signal.name;
    const currentStorageValue = localStorage.getItem(this.signal.localStorageId);
    if (currentStorageValue === null) {
      localStorage.setItem(this.signal.localStorageId, JSON.stringify(this.signal));
    } else {
      this.sync(JSON.parse(currentStorageValue));
    }
  }

  start() {}

  stop() {}

  sync(currentStorageValue) {}
}

export class Signal extends Pulse {
  #disposal = new Disposal("signal");
  #services = new Set();

  registerService(Service, options) {
    const Service = new Service(this, options);
    this.#services.add(Service);
    return Service;
  }

  start() {
    this.#services.forEach(async (Service) => {
      await Service.start();
      this.#disposal.add(() => Service.stop());
    });
  }

  dispose() {
    super.dispose();
    this.#disposal.dispose();
  }
}

//--
class ServiceManager {
  #extends = new Set(); // references to other service managers
  #services = new Set();

  has(service) {
    return this.#services.has(service);
  }
  add(service) {
    return this.#services.add(service);
  }
  get(service) {
    return this.#services.get(service);
  }
  all(){
    return new Set([...this.#services, ...this.#extends.reduce((a,c)=>[...a, ...c],[])]);
  }
}

class ProfileManager {
  #profiles = new Map();
  has(profileName) {
    return this.#profiles.has(profileName);
  }
  set(profileName) {
    const set = new ServiceManager();
    if (!this.has(profileName)) this.#profiles.set(profileName, set);
    return set;
  }
  get(profileName) {
    return this.#profiles.get(profileName);
  }
  ext(profileName, extendName) {
    const source = this.set(extendName); // ensure //
    const destination = this.set(profileName); // ensure //
    destination.ext(source)
  }

  reg(service, profileName = null) {
    const forAll = !!profileName;
    if (forAll) {
      this.#profiles.forEach((s) => s.add(service));
    } else {
      this.set(profileName).add(service);
    }
  }
}

export const profileManager = new ProfileManager();

profileManager.set("standard");
profileManager.ext("localStorage", "standard"); // localStorage extends standard, this is done by referencing sets
profileManager.ext("localStorageWebSockets", "localStorage"); // localStorageWebSockets extends localStorage

profileManager.reg(IdentityService, {}, "standard"); // register IdentityService in standard and thus whatever extends standard
profileManager.reg(LocalStorageService, {}, "localStorage");
profileManager.reg(LocalStorageServiceWebSocketsService, {}, "localStorageWebSockets");

//--

export function createSignal(name, value = null, profile = "standard") {
  const signal = new Signal(value);
  // register Services with signal
  profileManager.get(profile).all().forEach(({ Service, options }) => signal.registerService(Service, options));
  // start the signal and Services
  signal.start();

  // use enhanced signal functionality
  signal.name = name;

  return signal;
}
