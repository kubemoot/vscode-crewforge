import { describe, expect, it } from 'vitest';
import { Doors, MOOT_DOOR_SERVICE, serviceOfAddress } from '../src/discussion/door';
import { MootBeingCreatedError } from '../src/k8s/moot';
import { KubeError } from '../src/k8s/request';
import { moot, MOOT_PATH, PathTransport, serviceAndPod } from './mootClient';

describe('serviceOfAddress', () => {
  it.each([
    ['http://moot-door.team-a.svc.cluster.local', 'moot-door', 80],
    ['http://moot-door.team-a.svc', 'moot-door', 80],
    ['http://moot-door.team-a.svc.cluster.local:8080', 'moot-door', 8080],
    ['https://moot-door.team-a.svc.cluster.local', 'moot-door', 443],
      ])('finds the Service in %s', (address, service, port) => {
    expect(serviceOfAddress(address, 'team-a')).toEqual({ service, port });
  });

  it('uses the Moot door Service for an address that is not an in-cluster Service (the install Gateway name)', () => {
    expect(serviceOfAddress('https://moot.example.com/api/v1/namespaces/team-a', 'team-a')).toEqual({ service: MOOT_DOOR_SERVICE, port: 80 });
  });

  it('refuses a Service other than the Moot door, which a person\'s token would be sent to for nothing the Moot did', () => {
    expect(() => serviceOfAddress('http://payments.team-a.svc.cluster.local', 'team-a')).toThrow('not moot-door');
  });

  it('refuses an address it cannot read and a door in another namespace', () => {
    expect(() => serviceOfAddress('not a url', 'team-a')).toThrow('cannot read');
    expect(() => serviceOfAddress('http://moot-door.other.svc', 'team-a')).toThrow('another namespace');
  });
});

describe('Doors', () => {
  it("finds the Moot's door from its status, never from the crew's name, when the namespace has a Moot", async () => {
    const api = new PathTransport({ [MOOT_PATH]: moot('http://moot-door.team-a.svc.cluster.local'), ...serviceAndPod('team-a', 'moot-door') });
    expect(await new Doors(api).target('team-a', 'demo')).toEqual({ pod: 'moot-door-0', port: 8080 });
    expect(api.calls.some((c) => c.includes('demo-discussion'))).toBe(false);
  });

  it("a namespace whose Moot is not there yet is being created: nothing is sent, and no gateway of the crew's own is looked for", async () => {
    const api = new PathTransport(serviceAndPod('team-a', 'demo-discussion'));
    const doors = new Doors(api);
    await expect(doors.service('team-a', 'demo')).rejects.toBeInstanceOf(MootBeingCreatedError);
    await expect(doors.target('team-a', 'demo')).rejects.toThrow(/Moot of namespace team-a is being created, so CrewForge sent nothing/);
    expect(api.calls.some((c) => c.includes('services/'))).toBe(false);
  });

  it('a Moot being deleted is not one to send to either', async () => {
    const deleting = moot('http://moot-door.team-a.svc', undefined, { deletionTimestamp: '2026-12-02T00:00:00Z' });
    const api = new PathTransport({ [MOOT_PATH]: deleting, ...serviceAndPod('team-a', 'moot-door') });
    await expect(new Doors(api).target('team-a', 'demo')).rejects.toBeInstanceOf(MootBeingCreatedError);
    expect(api.calls.some((c) => c.includes('services/'))).toBe(false);
  });

  it('names the door Service for a crew of the namespace', async () => {
    const doors = new Doors(new PathTransport({ [MOOT_PATH]: moot('http://moot-door.team-a.svc') }));
    expect(await doors.service('team-a', 'demo')).toEqual({ service: 'moot-door', port: 80 });
  });

  it('says what is missing for the Moot door', async () => {
    const withMoot = new Doors(new PathTransport({ [MOOT_PATH]: moot('http://moot-door.team-a.svc') }));
    await expect(withMoot.target('team-a', 'demo')).rejects.toThrow(/door Service moot-door is not in namespace team-a.*Moot is Ready/);
  });

  it('refuses, in plain words, a Moot whose door has no address yet, and does not fall back to a crew gateway', async () => {
    const api = new PathTransport({ [MOOT_PATH]: moot(undefined), ...serviceAndPod('team-a', 'demo-discussion') });
    await expect(new Doors(api).target('team-a', 'demo')).rejects.toThrow('has no door address yet');
    expect(api.calls.some((c) => c.includes('services/'))).toBe(false);
  });

  it('names no door when the Moot cannot be read: it says what the account needs and looks at no Service', async () => {
    const api = new PathTransport({ [MOOT_PATH]: new KubeError('forbidden', 403), ...serviceAndPod('team-a', 'demo-discussion') });
    await expect(new Doors(api).target('team-a', 'demo')).rejects.toThrow(/may not read the Moot of namespace team-a.*get on moots in team-a/);
    expect(api.calls.some((c) => c.includes('services/'))).toBe(false);
  });

  it('names no crew gateway as the answer for availability either when the Moot cannot be read', async () => {
    const doors = new Doors(new PathTransport({ [MOOT_PATH]: new KubeError('forbidden', 403) }));
    await expect(doors.service('team-a', 'demo')).rejects.toThrow(/get on moots in team-a/);
  });

  it('refuses names that are not names, before any request', async () => {
    const api = new PathTransport();
    await expect(new Doors(api).service('Bad NS', 'demo')).rejects.toThrow('not a valid Kubernetes name');
    await expect(new Doors(api).service('team-a', 'Bad Crew')).rejects.toThrow('not a valid Kubernetes name');
  });
});
