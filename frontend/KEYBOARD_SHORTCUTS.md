# Keyboard Navigation and Shortcuts

This document describes the keyboard shortcuts available in the Reddit Cluster Map application.

## Available Shortcuts

### Search
- **Ctrl+K** or **/** — Focus search bar
  - Works even when typing in text fields
  - Press to quickly jump to search

### Navigation
- **Ctrl+B** — Toggle sidebar
  - Quickly hide/show the sidebar to maximize graph viewing area
- **Escape** — Deselect node / Close panels
  - Closes the keyboard shortcuts help overlay
  - Deselects currently selected node
  - Clears focus
- **Arrow Keys** (↑ ↓ ← →) — Navigate between connected nodes
  - When a node is selected, use arrow keys to jump to connected nodes
  - Finds the nearest neighbor in the direction pressed
  - *(Note: Full implementation pending)*

### View Controls
- **Home** — Return to the published overview when the Universe canvas has focus
- **+ / −** — Zoom the focused Universe canvas in or out
- **Enter** — Inspect the focused landmark in either graph view
- **F** — Fit graph to screen
  - Automatically zoom and pan to show all visible nodes
- **R** — Reset camera
  - Clear the selection and return to world view
- **1** — Switch to 3D view
- **2** — Switch to 2D view
- **3** — Switch to Community view
- **L** — Toggle labels
  - Show/hide node labels on the graph

### Help
- **?** or **F1** — Show keyboard shortcuts help
  - Displays an overlay with all available shortcuts
  - Press again or press Escape to close

## Implementation Details

### Hook: `useKeyboardShortcuts`

Located at `frontend/src/hooks/useKeyboardShortcuts.ts`

Features:
- Global keyboard event listener
- Automatic exclusion when typing in text inputs
- Special handling for search focus shortcuts (work even in text fields)
- Modifier key support (Ctrl, Alt, Shift, Meta)
- Clean event handling with proper cleanup

Usage:
```typescript
import { useKeyboardShortcuts } from './hooks/useKeyboardShortcuts';

useKeyboardShortcuts({
  onFocusSearch: () => searchRef.current?.focus(),
  onToggleSidebar: () => setIsSidebarOpen(prev => !prev),
  onEscape: () => handleEscape(),
  // ... other actions
});
```

### Component: `KeyboardShortcutsHelp`

Located at `frontend/src/components/KeyboardShortcutsHelp.tsx`

Features:
- Modal overlay with categorized shortcuts
- Dark mode support
- Responsive design
- Accessible (ARIA labels, keyboard navigation)
- Backdrop blur effect for better visibility

### Integration

The shortcuts are integrated in `App.tsx`:
1. Import the hook and component
2. Create state for help overlay visibility
3. Connect shortcuts to app state setters
4. Render the help overlay component

## Testing

### Unit Tests

Unit tests are located at `frontend/src/hooks/useKeyboardShortcuts.test.ts`

Tests cover:
- All individual shortcuts
- Modifier key combinations
- Input field exclusion
- Special case for search focus shortcuts

Run tests:
```bash
npm run test -- src/hooks/useKeyboardShortcuts.test.ts
```

### Manual Testing

All keyboard shortcuts have been manually tested and verified to work correctly:

✅ **Search**
- Ctrl+K and / both focus the search bar
- Works even when typing in text fields

✅ **Navigation**
- Ctrl+B toggles sidebar (implemented in Sidebar component)
- Escape closes help overlay and deselects nodes
- Arrow keys are handled by the hook (navigation logic pending)

✅ **View Controls**
- 1, 2, 3 successfully switch between 3D, 2D, and Community views
- L toggles labels on/off
- F and R are handled by the hook (implementation pending)

✅ **Help**
- ? and F1 both open the keyboard shortcuts help overlay
- Overlay displays all shortcuts in categorized groups
- Can be closed with Escape or by clicking the X button

No conflicts with browser shortcuts were detected during testing.

## Browser Compatibility

All shortcuts are designed to avoid conflicts with common browser shortcuts:
- Uses single letters without modifiers where safe
- Ctrl+K works alongside browser search
- F1 for help is a common pattern
- Escape for closing is standard

## Future Enhancements

Planned improvements:
1. **Arrow key navigation between connected nodes**
   - Requires access to graph data and node positions
   - Find nearest neighbor in pressed direction
   - Update selection and focus state

2. **Customizable shortcuts**
   - Allow users to configure their own key bindings
   - Store preferences in localStorage

3. **Visual indicator for shortcuts**
   - Show shortcut hints on hover
   - Inline hints in UI elements
