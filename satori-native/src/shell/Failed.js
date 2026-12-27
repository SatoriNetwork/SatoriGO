// What went wrong, in place of what could not be shown, with a way to try again. An error in the section ends here:
// left to React Native it would close the whole app, the wallet with it.
import { Component } from 'react';
import { Actions, Button, Card } from '../parts/kit.js';
import { T } from '../parts/text.js';

export function Failed({ title = 'Satori could not start', message, note, onAgain, children }) {
  return (
    <Card title={title} style={{ margin: 16 }}>
      <T error testID="failed-why">{message}</T>
      {note ? <T muted small style={{ marginTop: 8 }}>{note}</T> : null}
      <Actions>
        {children}
        <Button kind={children ? '' : 'primary'} testID="try-again" label="Try again" onPress={onAgain} />
      </Actions>
    </Card>
  );
}

/** Draws `fallback(error, again)` in place of what threw while being drawn. */
export class Boundary extends Component {
  state = { error: null };

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error) {
    console.error('[satori]', error);
  }

  render() {
    const { error } = this.state;
    return error ? this.props.fallback(error, () => this.setState({ error: null })) : this.props.children;
  }
}
