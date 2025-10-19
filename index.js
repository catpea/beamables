import Aestus from 'aestus';
import { ManagedResourceScope } from 'dirge';

class MapSet {
  #map = new Map();

  #ensure(mapKey) {
    if (!this.#map.has(mapKey)) this.#map.set(mapKey, new Set());
    return this.#map.get(mapKey);
  }

  add(mapKey, setItem) {
    this.#ensure(mapKey).add(setItem); // add item to upserted set
  }
  get(mapKey) {
    return this.#ensure(mapKey); // return set even if empty
  }
}

/*
// How are symbols used?
class MyClass {
  constructor(data, options) {
    this[Signal.Access] = new Signal(this, options);
  }
}
const myClass = new MyClass();
// now to access the signal you need the
myClass[Signal.Access].set(1); // sets signal to 1
*/

class Symbols {
   static Access = Symbol('I.am.Signal');
   static Value  = Symbol('Signal.setValue');
}

class Collections extends Symbols {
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
  get subscribers(){
    return this.#subscribers;
  }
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
  #options;

  constructor(value, options) {
    super();
    this.#value = value;
    this.#options = options;
  }

  get options() {
    return this.#options;
  }

  get value() {
    return this.get();
  }

  set value(v) {
    this.set(v);
  }

  // raw is used for assignament and unrestricted access
  get raw() {
    return this.#value;
  }
  set raw(newValue) {
    this.#value = newValue;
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
    const response = super.subscribe(subscriber);
    return response;
  }
  dispose() {
    super.dispose();
  }

}



class Service {
  after = [];
  constructor(signal) {
    this.signal = signal;
  }
  // Sub classing
  init() { }
  start() { }
  stop() { }
}

class IdentityService extends Service {
  init() {
    this.signal.id = Aestus.long(32);
    this.signal.name = "unnamed";
    this.signal.domainName = "global";
    this.signal.storageSeparator = "--";
  }
}

class LocalStorageService extends Service {
  after = [IdentityService];

  defineSignalProperty(name, options) {
    Object.defineProperty(this.signal, name, options);
  }

  init() {
    this.disposal = this.signal.disposal.scope(this.constructor.name);

    // Add Variable To Signal
    this.defineSignalProperty("localStorageId", {
      value: this.signal.domainName + this.signal.storageSeparator + this.signal.name,
      enumerable: false, // won't show up in for...in loops
    });

    // // Add Method To Signal Example: Define a new method using Object.defineProperty
    // this.defineSignalProperty("sync", {
    //   // value: function (...) {...},
    //   enumerable: false, // won't show up in for...in loops
    // });
  }

  start() {

    const currentStorageValue = localStorage.getItem(this.signal.localStorageId);
    if (currentStorageValue === null) {
      localStorage.setItem(this.signal.localStorageId, JSON.stringify(this.signal));
    } else {
      this.signal.sync(JSON.parse(currentStorageValue));
    }
    const valueMonitor = (event) => (event.key === this.signal.localStorageId)?this.signal.sync(JSON.parse(event.newValue)):0;
    window.addEventListener("storage", valueMonitor);
    this.disposal.add(() => window.removeEventListener("storage", valueMonitor));

  }

  stop() {
    this.disposal.dispose();
  }

}

class LocalStorageServiceWebSocketsService extends Service {
  after = [LocalStorageService];
  // data comes from web sockets. uses sync
}

class LocalStorageServiceServerPushsService extends Service {
  after = [LocalStorageService];
  // data comes from HTTP server push
}

export class Services extends Pulse {

  disposal = new ManagedResourceScope("signal");
  #running = new Set();
  #features = new MapSet(); // for debug, which service contributed features

  async start() {
    for (const Service of this.options.services) {
      await this.#startService(Service);
    }
  }

  async #startService(Service) {
    if (this.#running.has(Service)) return;

    if (Service.after && Service.after.length > 0) {
      for (const dep of Service.after) {
        if (this.#running.has(dep)) continue; // optimization
        await this.#startService(dep);
      }
    }

    const service = new Service(this);
    await service.start();
    this.disposal.add(() => service.stop());

    this.#running.add(Service);
  }

  dispose() {
    super.dispose();
    this.disposal.dispose();
  }


}

// -- //

export class Signal extends Services { }

export class Synchronizable extends Signal {
  #rev = 1;
  #revId = Aestus.long(32);
  #maxConflicts = 8;
  #conflicts = [];

  set(newValue, rev=null, revId=null) {
    if (Object.is(newValue, this.get())) return;

    this.raw = newValue;

    const standardIncrement = (rev===null);
    const synchronizationMode = (rev !== null && revId !== null);

    if(standardIncrement){
      // new revision number, new reisionId (tie breaker and differntiator)
      this.#rev = this.#rev + 1;
      this.#revId = Aestus.long(32);
    }else if (synchronizationMode){
      // match remote signal
      this.#rev = rev;
      this.#revId = revId;
    }

    this.notify(this.raw);

  }

  notify(value) {
    const rev = this.rev;
    const revId = this.revId;
    for (const subscriber of this.subscribers) subscriber(value, {rev, revId});
  }

  get rev() {
     return this.#rev;
   }

   get revId() {
     return this.#revId;
   }

  // this will never be used in context of this class, it exists here for ease of reading the code.
  sync({ rev, revId, value }) {

    // check for conflicts
    if (rev === this.#rev && revId !== this.revId) {
       this.#conflicts.push({ rev, revId, value });
       if (this.#conflicts.length > this.#maxConflicts) this.#conflicts.splice(0, this.#conflicts.length - this.#maxConflicts);
     }

     // begin sync
     if (rev > this.rev) {
       // if remote revision is higher, it wins, we set data and adopt its properties
       this.set(value, rev, revId);
     } else if (rev == this.rev && revId > this.revId) {
       // if remote revision is the same we have a crisis a conflict, and use revId as tie breaker
       // we do not perform a set unless revision is higher
       this.set(value, rev, revId);
     } else {
       // ignore because revision is lower than the current, remote data is old
     }

  }
}

// combines multiple references into a single list.
class ServiceList {
  #extends = new Set(); // references to other service managers
  #services = new Set();

  ext(serviceList) {
    return this.#extends.add(serviceList);
  }
  has(Service) {
    return this.#services.has(Service);
  }
  add(Service) {
    return this.#services.add(Service);
  }
  get(Service) {
    return this.#services.get(Service);
  }
  all() {
    return new Set([...this.#services, ...this.#extends.reduce((a, c) => [...a, ...c], [])]);
  }
  [Symbol.iterator]() {
    return this.all()[Symbol.iterator](); // Return the iterator of the array directly
  }
}

// stores collections of plugins under a name
class ProfileManager {
  #profiles = new Map();
  has(profileName) {
    return this.#profiles.has(profileName);
  }
  set(profileName) {
    if (!this.has(profileName)) this.#profiles.set(profileName, new ServiceList());
    return this.#profiles.get(profileName);
  }
  get(profileName) {
    return this.#profiles.get(profileName);
  }
  ext(profileName, extendName) {
    const source = this.set(extendName); // ensure //
    const destination = this.set(profileName); // ensure //
    destination.ext(source);
  }

  reg(Service, profileName = null) {
    const forAll = !!profileName;
    if (forAll) {
      this.#profiles.forEach((s) => s.add(Service));
    } else {
      this.set(profileName).add(Service);
    }
  }
}

export const profileManager = new ProfileManager();

profileManager.set("standard");
profileManager.ext("localStorage", "standard"); // localStorage extends standard, this is done by referencing sets
profileManager.ext("localStorageWebSockets", "localStorage"); // localStorageWebSockets extends localStorage

profileManager.reg(IdentityService, "standard"); // register IdentityService in standard and thus whatever extends standard
profileManager.reg(LocalStorageService, "localStorage");
profileManager.reg(LocalStorageServiceWebSocketsService, "localStorageWebSockets");

//--

export async function create(Class, setup) {

  const defaults = {
    profile: "standard",
    get name() {
      return "unnamed-" + Aestus.easy();
    },
    value: null,
    options: {},
  };
  const { name, value, options, profile } = Object.assign({}, defaults, setup);

  // -- //

  const services = profileManager.get(profile);
  const signal = new Class(value, { ...options, name, services });
  await signal.init();
  await signal.start();
  return signal;
}

// -- //
export async function createPulse({value, options}) {
  return new Pulse(value, options);
}
export async function createSignal(setup) {
  return create(Signal, setup);
}
export async function createSynchronizable(setup) {
  return create(Synchronizable, setup);
}
