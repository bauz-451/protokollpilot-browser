export class ProtocolWriter {
  revisions = new Map<string, number>();
  blocked = new Set<string>();
  pending = new Map<string, any>();
  queue: Promise<unknown> = Promise.resolve();
  save(session: any, options: {create?: boolean; recovery?: boolean} = {}) {
    const snapshot = JSON.parse(JSON.stringify(session));
    const task = this.queue.then(async () => {
      const id = snapshot.id;
      if (this.blocked.has(id)) throw new Error("Dieses Protokoll wurde gelöscht oder in einem anderen Tab geändert. Bitte lade den aktuellen Stand aus dem Archiv; sichere zuvor deine Eingaben als Datei.");
      const send = async (body: any) => {
        this.pending.set(id, body);
        const response = await fetch('/api/protocols', {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(body), keepalive:JSON.stringify(body).length < 60000});
        const data = await response.json();
        if (!response.ok) {
          if (response.status >= 400 && response.status < 500) this.pending.delete(id);
          if ([409,410,428].includes(response.status)) {this.blocked.add(id); this.pending.delete(id);}
          throw new Error(data.error || 'Speichern fehlgeschlagen. Bitte erneut versuchen.');
        }
        this.revisions.set(id, data.revision);
        this.pending.delete(id);
        return data;
      };
      const previous = this.pending.get(id);
      if (previous) {
        const data = await send(previous);
        if (JSON.stringify(previous.session) === JSON.stringify(snapshot) && (!options.recovery || previous.recovery)) return data;
      }
      return send({id, session:snapshot, revision:this.revisions.get(id) ?? 0, writeId:crypto.randomUUID(), ...options, create: options.create && !this.revisions.has(id)});
    });
    this.queue = task.catch(() => {});
    return task;
  }
}

export function berlinDate(date = new Date()) {
  return new Intl.DateTimeFormat('sv-SE', {timeZone:'Europe/Berlin', year:'numeric',month:'2-digit',day:'2-digit'}).format(date);
}

export function berlinTime(date = new Date()) {
  return new Intl.DateTimeFormat('de-DE', {timeZone:'Europe/Berlin', hour:'2-digit', minute:'2-digit', hour12:false}).format(date);
}

export function substituteStatement(substituteMembers: number) {
  return substituteMembers > 0
    ? 'Das beziehungsweise die Ersatzmitglied(er) wurde(n) über die Geheimhaltungspflicht gemäß § 79 BetrVG und die strafrechtlichen Folgen einer Verletzung von Geheimnissen gemäß § 120 BetrVG informiert.'
    : 'An der Sitzung haben keine Ersatzmitglieder teilgenommen.';
}
